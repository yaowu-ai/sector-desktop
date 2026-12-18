import { Alert, Button, Result, Spin } from "antd";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { DesktopLoginPage } from "../pages/DesktopLoginPage";
import { setLicenseEntitlements } from "../services/api";
import { createRefreshSingleFlight } from "../services/refreshQueue";
import {
  activateDesktopDevice,
  applyDesktopAuthResponse,
  buildDesktopSchedulerCredential,
  buildDesktopSession,
  clearDesktopSession,
  deactivateDesktopDevice,
  desktopLogin,
  desktopRefresh,
  getDesktopApiBaseUrl,
  getDeviceFingerprint,
  isDesktopAuthExpiredError,
  issueDesktopSchedulerCredential,
  loadCurrentSubscription,
  loadDesktopSession,
  loadVerifiedCurrentLicense,
  readDesktopLicenseLimits,
  saveDesktopApiBaseUrl,
  saveDesktopSession,
  type DesktopDeviceResponse,
  type DesktopLicenseCurrentResponse,
  type DesktopSession,
  type DesktopSubscriptionCurrentResponse,
} from "../services/desktopApi";

const ENTITLEMENT_POLL_MS = 10 * 1000;
const SCHEDULER_CREDENTIAL_MIN_VALID_MS = 60 * 1000;
const ACCESS_TOKEN_REFRESH_AHEAD_MS = 60 * 1000;
const AUTH_SUPERSEDED = "桌面登录状态已变更";

interface DesktopAuthContextValue {
  apiBaseUrl: string;
  session: DesktopSession | null;
  device: DesktopDeviceResponse | null;
  subscription: DesktopSubscriptionCurrentResponse | null;
  license: DesktopLicenseCurrentResponse | null;
  loading: boolean;
  error: string | null;
  entitlementWarning: string | null;
  login: (values: {
    apiBaseUrl: string;
    username: string;
    password: string;
  }) => Promise<{ authorized: boolean }>;
  refreshEntitlement: () => Promise<void>;
  unbindCurrentDevice: () => Promise<void>;
  logout: () => void;
}

interface EntitlementHydrationResult {
  subscription: DesktopSubscriptionCurrentResponse;
  license: DesktopLicenseCurrentResponse;
}

interface EntitlementRequestEntry {
  key: string;
  request: Promise<EntitlementHydrationResult>;
}

export const DesktopAuthContext = createContext<DesktopAuthContextValue | null>(null);

export function DesktopAuthProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [apiBaseUrl, setApiBaseUrl] = useState(getDesktopApiBaseUrl);
  const [session, setSession] = useState<DesktopSession | null>(null);
  const [device, setDevice] = useState<DesktopDeviceResponse | null>(null);
  const [subscription, setSubscription] =
    useState<DesktopSubscriptionCurrentResponse | null>(null);
  const [license, setLicense] = useState<DesktopLicenseCurrentResponse | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entitlementWarning, setEntitlementWarning] = useState<string | null>(
    null,
  );
  const entitlementRequestRef = useRef<EntitlementRequestEntry | null>(null);
  const refreshSingleFlightRef = useRef<ReturnType<typeof createRefreshSingleFlight<DesktopSession>> | null>(null);
  const authEpoch = useRef(0);
  const loggingOut = useRef(false);
  const sessionRef = useRef<DesktopSession | null>(null);
  sessionRef.current = session;

  const clearRuntimeState = useCallback(() => {
    setSession(null);
    setDevice(null);
    setSubscription(null);
    setLicense(null);
  }, []);

  const refreshSessionIfNeeded = useCallback(
    async (current: DesktopSession, nextApiBaseUrl = apiBaseUrl) => {
      if (loggingOut.current) throw new Error(AUTH_SUPERSEDED);
      const epoch = authEpoch.current;
      const remainingMs = current.expiresAt - Date.now();
      if (remainingMs > ACCESS_TOKEN_REFRESH_AHEAD_MS) {
        return current;
      }
      if (!current.refreshToken) {
        if (remainingMs <= 0) {
          throw new Error("登录状态已过期，请重新登录");
        }
        return current;
      }

      if (!refreshSingleFlightRef.current) {
        refreshSingleFlightRef.current = createRefreshSingleFlight<DesktopSession>();
      }
      const refreshToken = current.refreshToken;
      const refreshKey = `${nextApiBaseUrl}|${refreshToken}`;
      return refreshSingleFlightRef.current(refreshKey, async () => {
        try {
          const auth = await desktopRefresh(current, nextApiBaseUrl);
          if (epoch !== authEpoch.current) throw new Error(AUTH_SUPERSEDED);

          const latest = loadDesktopSession();
          if (
            latest &&
            latest.refreshToken &&
            latest.refreshToken !== refreshToken &&
            latest.expiresAt > Date.now()
          ) {
            setSession(latest);
            return latest;
          }

          const nextSession = applyDesktopAuthResponse(current, auth);
          saveDesktopSession(nextSession);
          setSession(nextSession);
          return nextSession;
        } catch (error) {
          if (epoch !== authEpoch.current) throw new Error(AUTH_SUPERSEDED);

          // Another desktop instance may have rotated the token successfully.
          // Reuse that session instead of clearing a valid login after a stale-token 4011.
          if (isDesktopAuthExpiredError(formatError(error))) {
            const latest = loadDesktopSession();
            if (
              latest &&
              latest.refreshToken &&
              latest.refreshToken !== refreshToken &&
              latest.expiresAt > Date.now()
            ) {
              setSession(latest);
              return latest;
            }
          }
          throw error;
        }
      });
    },
    [apiBaseUrl],
  );

  const hydrateEntitlement = useCallback(
    async (nextSession: DesktopSession, nextApiBaseUrl = apiBaseUrl) => {
      if (loggingOut.current) throw new Error(AUTH_SUPERSEDED);
      const epoch = authEpoch.current;
      const freshSession = await refreshSessionIfNeeded(
        nextSession,
        nextApiBaseUrl,
      );
      const requestKey = `${nextApiBaseUrl}|${freshSession.accessToken}`;
      if (entitlementRequestRef.current?.key === requestKey) {
        return entitlementRequestRef.current.request;
      }

      const request = (async () => {
        const nextSubscription = await loadCurrentSubscription(
          freshSession,
          nextApiBaseUrl,
        );
        if (epoch !== authEpoch.current) throw new Error(AUTH_SUPERSEDED);
        setSubscription(nextSubscription);

        if (nextSubscription.status !== "active") {
          const unavailableLicense =
            buildUnavailableLicense("当前账号没有有效订阅");
          setDevice(null);
          setLicense(unavailableLicense);
          return {
            subscription: nextSubscription,
            license: unavailableLicense,
          };
        }

        const nextDevice = await activateDesktopDevice(
          freshSession,
          nextApiBaseUrl,
        );
        const nextLicense = await loadVerifiedCurrentLicense(
          freshSession,
          nextApiBaseUrl,
        );
        const nextLimits = readDesktopLicenseLimits(nextLicense);
        let nextSessionWithCredential: DesktopSession = freshSession;
        if (nextLimits.scheduler) {
          if (!hasFreshSchedulerCredential(freshSession)) {
            const schedulerCredential = buildDesktopSchedulerCredential(
              await issueDesktopSchedulerCredential(
                freshSession,
                nextApiBaseUrl,
              ),
            );
            nextSessionWithCredential = {
              ...freshSession,
              schedulerCredential,
            };
          }
        } else if (freshSession.schedulerCredential) {
          nextSessionWithCredential = {
            ...freshSession,
            schedulerCredential: undefined,
          };
        }
        if (epoch !== authEpoch.current) throw new Error(AUTH_SUPERSEDED);
        saveDesktopSession(nextSessionWithCredential);
        setSession(nextSessionWithCredential);
        setDevice(nextDevice);
        setLicense(nextLicense);
        return {
          subscription: nextSubscription,
          license: nextLicense,
        };
      })();

      entitlementRequestRef.current = { key: requestKey, request };
      try {
        return await request;
      } finally {
        if (entitlementRequestRef.current?.request === request) {
          entitlementRequestRef.current = null;
        }
      }
    },
    [apiBaseUrl, refreshSessionIfNeeded],
  );

  const logout = useCallback(async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    authEpoch.current++;
    clearDesktopSession();
    await signOutEmbeddedWorkspaces();
    clearDesktopSession();
    clearRuntimeState();
    setError(null);
    setEntitlementWarning(null);
  }, [clearRuntimeState]);

  const unbindCurrentDevice = useCallback(async () => {
    if (!session) return;

    setLoading(true);
    setError(null);
    setEntitlementWarning(null);
    try {
      await deactivateDesktopDevice(session, apiBaseUrl);
      logout();
    } catch (error) {
      const message = formatError(error);
      setError(message);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, logout, session]);

  const refreshEntitlement = useCallback(async () => {
    if (!session) return;

    setLoading(true);
    setError(null);
    setEntitlementWarning(null);
    try {
      await hydrateEntitlement(session, apiBaseUrl);
    } catch (error) {
      if (error instanceof Error && error.message === AUTH_SUPERSEDED) return;
      const message = formatError(error);
      if (isDesktopAuthExpiredError(message)) {
        logout();
        return;
      }
      if (isTransientEntitlementError(message)) {
        setEntitlementWarning(message);
        return;
      }
      setError(message);
      setLicense(buildUnavailableLicense(message));
      throw error;
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, hydrateEntitlement, logout, session]);

  const login = useCallback(
    async (values: {
      apiBaseUrl: string;
      username: string;
      password: string;
    }) => {
      const nextApiBaseUrl = values.apiBaseUrl.trim();
      loggingOut.current = false;
      const epoch = ++authEpoch.current;
      setLoading(true);
      setError(null);
      setEntitlementWarning(null);
      try {
        saveDesktopApiBaseUrl(nextApiBaseUrl);
        setApiBaseUrl(nextApiBaseUrl);
        const auth = await desktopLogin(
          values.username,
          values.password,
          nextApiBaseUrl,
        );
        if (epoch !== authEpoch.current) throw new Error(AUTH_SUPERSEDED);
        const nextSession = buildDesktopSession(values.username, auth);
        saveDesktopSession(nextSession);
        setSession(nextSession);
        const entitlement = await hydrateEntitlement(
          nextSession,
          nextApiBaseUrl,
        );
        return {
          authorized:
            entitlement.subscription.status === "active" &&
            entitlement.license.status === "active",
        };
      } catch (error) {
        if (error instanceof Error && error.message === AUTH_SUPERSEDED) return { authorized: false };
        clearDesktopSession();
        clearRuntimeState();
        const message = formatError(error);
        setError(message);
        throw error;
      } finally {
        setLoading(false);
      }
    },
    [clearRuntimeState, hydrateEntitlement],
  );

  useEffect(() => {
    const bootstrap = async () => {
      const saved = loadDesktopSession();
      if (!saved) {
        setLoading(false);
        return;
      }

      setSession(saved);
      try {
        await hydrateEntitlement(saved, apiBaseUrl);
      } catch (error) {
        if (error instanceof Error && error.message === AUTH_SUPERSEDED) return;
        const message = formatError(error);
        if (isDesktopAuthExpiredError(message)) {
          clearDesktopSession();
          clearRuntimeState();
        } else if (isTransientEntitlementError(message)) {
          setEntitlementWarning(message);
        } else {
          setError(message);
          setLicense(buildUnavailableLicense(message));
        }
      } finally {
        setLoading(false);
      }
    };

    void bootstrap();
  }, []);

  useEffect(() => {
    if (!session) return;

    const pollEntitlement = async () => {
      const current = sessionRef.current;
      if (!current || loggingOut.current) return;
      try {
        await hydrateEntitlement(current, apiBaseUrl);
        setEntitlementWarning(null);
        setError(null);
      } catch (error) {
        if (error instanceof Error && error.message === AUTH_SUPERSEDED) return;
        const message = formatError(error);
        if (isDesktopAuthExpiredError(message)) {
          logout();
          return;
        }
        if (isTransientEntitlementError(message)) {
          setEntitlementWarning(message);
          return;
        }
        setError(message);
        setLicense(buildUnavailableLicense(message));
      }
    };

    const id = window.setInterval(() => {
      void pollEntitlement();
    }, ENTITLEMENT_POLL_MS);

    return () => window.clearInterval(id);
  }, [apiBaseUrl, hydrateEntitlement, logout, session]);

  useEffect(() => {
    const limits = readDesktopLicenseLimits(license);
    void setLicenseEntitlements({
      ...limits,
      userRole: session?.userRole ?? 2,
      apiBaseUrl,
      accessToken: session?.accessToken ?? "",
      schedulerToken: session?.schedulerCredential?.schedulerToken ?? "",
      deviceFingerprint: getDeviceFingerprint(),
    }).catch(() => undefined);
  }, [apiBaseUrl, license, session?.accessToken, session?.userRole, session?.schedulerCredential?.schedulerToken]);

  const value = useMemo(
    () => ({
      apiBaseUrl,
      session,
      device,
      subscription,
      license,
      loading,
      error,
      entitlementWarning,
      login,
      refreshEntitlement,
      unbindCurrentDevice,
      logout,
    }),
    [
      apiBaseUrl,
      device,
      entitlementWarning,
      error,
      license,
      loading,
      login,
      logout,
      refreshEntitlement,
      session,
      subscription,
      unbindCurrentDevice,
    ],
  );

  return (
    <DesktopAuthContext.Provider value={value}>
      {children}
    </DesktopAuthContext.Provider>
  );
}

export async function signOutEmbeddedWorkspaces() {
  const tasks: Promise<unknown>[] = [];
  window.dispatchEvent(new CustomEvent("account-matrix:before-logout", { detail: { tasks } }));
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([Promise.allSettled(tasks), new Promise(resolve => {
      timeout = setTimeout(resolve, 3000);
    })]);
  } finally { clearTimeout(timeout); }
}

export function DesktopAuthGate({ children }: { children: React.ReactNode }) {
  const auth = useDesktopAuth();

  if (auth.loading && !auth.session) {
    return (
      <div className="desktop-auth-loading">
        <Spin tip="正在检查授权..." />
      </div>
    );
  }

  if (!auth.session) {
    return (
      <DesktopLoginPage
        apiBaseUrl={auth.apiBaseUrl}
        error={auth.error}
        onLogin={auth.login}
      />
    );
  }

  if (auth.loading && (!auth.subscription || !auth.license)) {
    return (
      <div className="desktop-auth-loading">
        <Spin tip="正在检查订阅和授权..." />
      </div>
    );
  }

  if (auth.license?.status !== "active") {
    return (
      <div className="desktop-auth-result">
        <Result
          status="warning"
          title="当前账号暂无可用授权"
          subTitle={formatEntitlementDetail(
            auth.subscription?.status,
            auth.license?.status,
            auth.error,
          )}
          extra={[
            <Button
              key="refresh"
              type="primary"
              loading={auth.loading}
              onClick={() => void auth.refreshEntitlement()}
            >
              重新检查
            </Button>,
            <Button key="logout" onClick={auth.logout}>
              退出登录
            </Button>,
          ]}
        />
        {auth.error ? (
          <Alert type="error" showIcon message={auth.error} />
        ) : null}
      </div>
    );
  }

  return <>{children}</>;
}

export function useDesktopAuth() {
  const context = useContext(DesktopAuthContext);
  if (!context) {
    throw new Error("useDesktopAuth must be used inside DesktopAuthProvider");
  }
  return context;
}

function formatEntitlementDetail(
  subscriptionStatus?: DesktopSubscriptionCurrentResponse["status"],
  licenseStatus?: DesktopLicenseCurrentResponse["status"],
  error?: string | null,
) {
  if (error) return error;
  if (subscriptionStatus && subscriptionStatus !== "active") {
    return `订阅状态：${subscriptionStatus}`;
  }
  if (licenseStatus) {
    return `License 状态：${licenseStatus}`;
  }
  return "请确认该产品用户已创建有效订阅、当前设备已激活，并且 License 未过期。";
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function buildUnavailableLicense(
  reason: string,
): DesktopLicenseCurrentResponse {
  return {
    licenseId: null,
    status: "not_configured",
    claims: { reason },
    signature: null,
    algorithm: null,
    signedPayload: null,
    source: "configured",
  };
}

function isTransientEntitlementError(message: string) {
  return (
    message.includes("无法连接服务端") ||
    message.includes("网络") ||
    message.includes("请求失败：HTTP 5") ||
    message.includes("服务开了点小差") ||
    message.includes("请稍后")
  );
}

function hasFreshSchedulerCredential(session: DesktopSession) {
  const credential = session.schedulerCredential;
  return Boolean(
    credential?.schedulerToken &&
      credential.expiresAt - Date.now() > SCHEDULER_CREDENTIAL_MIN_VALID_MS,
  );
}
