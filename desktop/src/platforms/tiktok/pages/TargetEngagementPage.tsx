import {
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import {
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Target,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { confirmDanger } from "../../../components/ConfirmDanger";
import { PageHeader } from "../../../components/PageHeader";
import { ProcessOutputPanel } from "../../../components/ProcessOutputPanel";
import { StatusTag } from "../../../components/StatusTag";
import { AccountBrowserEnvironment } from "../../../components/AccountBrowserEnvironment";
import { useDesktopAuth } from "../../../app/DesktopAuthContext";
import { usePlatformContext } from "../../../app/PlatformContext";
import {
  loadConfig,
} from "../../../services/api";
import {
  queryTargetStats,
  queryTargetWatermarks,
  resetTargetWatermark,
  runPlatformTask,
  saveTargetEngagementSettings,
} from "../services";
import { readDesktopLicenseLimits } from "../../../services/desktopApi";
import { getPlatformLabel, isExecutablePlatform } from "../..";
import type {
  Account,
  ConfigSnapshot,
  TargetAccountStats,
  TargetEngagementSettings,
  TargetHandleStats,
  TargetStatsSummary,
  TargetWatermark,
} from "../../../services/types";

const DEFAULT_TARGET_SETTINGS: TargetEngagementSettings = {
  enabled: false,
  handles: [],
  participants: [],
  followTaskEnabled: false,
  followingFeedEnabled: false,
  followingBrowseMinutes: [5, 10],
  followingLikeProbability: 0.35,
  followingRepostEnabled: false,
  followingRepostProbability: 0.1,
  firstRunLatestN: 1,
  maxVideosPerRun: 3,
  likeProbability: 0.8,
  commentProbability: 0.3,
  commentsFile: "comments_brand.txt",
  follow: false,
  followProbability: 0.2,
};

interface TargetEngagementPageProps {
  hideProcessOutput?: boolean;
  onDataChanged?: () => void | Promise<void>;
}

export function TargetEngagementPage({
  hideProcessOutput = false,
  onDataChanged,
}: TargetEngagementPageProps = {}) {
  const { currentPlatform } = usePlatformContext();
  const { license } = useDesktopAuth();
  const licenseLimits = readDesktopLicenseLimits(license);
  const [form] = Form.useForm<TargetEngagementSettings>();
  const [snapshot, setSnapshot] = useState<ConfigSnapshot | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [watermarks, setWatermarks] = useState<TargetWatermark[]>([]);
  const [targetStats, setTargetStats] = useState<TargetStatsSummary>({
    scope: "all",
    label: "全部",
    byAccount: [],
    byHandle: [],
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [resettingKey, setResettingKey] = useState<string>();

  const followEnabled = Form.useWatch("followTaskEnabled", form);
  const followingFeedEnabled = Form.useWatch("followingFeedEnabled", form);
  const followingRepostEnabled = Form.useWatch("followingRepostEnabled", form);
  const formValues = Form.useWatch([], form);
  const selectedParticipants = Form.useWatch("participants", form) ?? [];

  const executableAccounts = useMemo(
    () =>
      accounts.filter(
        (account) => account.enabled && isExecutablePlatform(account.platform),
      ),
    [accounts],
  );
  const participantOptions = useMemo(
    () =>
      accounts.map((account) => ({
        value: account.id,
        label: `${account.id} · ${getPlatformLabel(account.platform)}${account.enabled ? "" : "（停用）"}${
          isExecutablePlatform(account.platform) ? "" : "（未适配）"
        }`,
        disabled: !account.enabled || !isExecutablePlatform(account.platform),
      })),
    [accounts],
  );
  const executableParticipantAccounts = useMemo(() => {
    const selected = new Set(selectedParticipants);
    return executableAccounts.filter((account) => selected.has(account.id));
  }, [executableAccounts, selectedParticipants]);
  const selectAllParticipants = useCallback(() => {
    form.setFieldValue(
      "participants",
      executableAccounts.map((account) => account.id),
    );
  }, [executableAccounts, form]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [nextSnapshot, nextWatermarks, nextStats] = await Promise.all([
        loadConfig(),
        queryTargetWatermarks({ platform: currentPlatform }),
        queryTargetStats({ scope: "all", platform: currentPlatform }),
      ]);
      const nextPlatformAccounts = nextSnapshot.accounts.filter(
        (account) => account.platform === currentPlatform,
      );
      const nextPlatformAccountIds = new Set(
        nextPlatformAccounts.map((account) => account.id),
      );
      setSnapshot(nextSnapshot);
      setAccounts(nextPlatformAccounts);
      setWatermarks(
        nextWatermarks.filter((watermark) =>
          nextPlatformAccountIds.has(watermark.ourAccount),
        ),
      );
      setTargetStats(filterTargetStats(nextStats, nextPlatformAccountIds));
      form.setFieldsValue(
        filterTargetParticipants(
          normalizeTargetSettings(nextSnapshot.targetEngagement),
          nextPlatformAccountIds,
        ),
      );
    } catch (error) {
      message.error(formatError(error));
    } finally {
      setLoading(false);
    }
  }, [currentPlatform, form]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const saveSettings = async () => {
    if (!licenseLimits.targetEngagement) {
      message.warning("当前套餐不支持目标号互动");
      return;
    }
    const values = normalizeTargetSettings(await form.validateFields());
    setSaving(true);
    try {
      await saveTargetEngagementSettings(values, currentPlatform);
      message.success("目标号互动配置已保存");
      await refresh();
      await onDataChanged?.();
    } catch (error) {
      message.error(formatError(error));
    } finally {
      setSaving(false);
    }
  };

  const confirmRunFollow = () => {
    if (!licenseLimits.targetEngagement) {
      message.warning("当前套餐不支持目标号互动");
      return;
    }
    const settings = normalizeTargetSettings(form.getFieldsValue(true));
    if (!settings.followTaskEnabled) {
      message.warning("请先启用关注任务");
      return;
    }
    if (settings.handles.length === 0) {
      message.warning("关注任务至少需要配置一个目标号");
      return;
    }
    if (executableParticipantAccounts.length === 0) {
      message.warning("没有可执行的参与账号");
      return;
    }

    Modal.confirm({
      title: "确认立即执行关注任务",
      okText: "确认执行",
      cancelText: "取消",
      width: 620,
      content: (
        <Descriptions
          size="small"
          column={1}
          bordered
          style={{ marginTop: 12 }}
        >
          <Descriptions.Item label="目标号">
            {settings.handles.map((handle) => `@${handle}`).join(", ")}
          </Descriptions.Item>
          <Descriptions.Item label="参与账号">
            {executableParticipantAccounts
              .map((account) => account.id)
              .join(", ")}
          </Descriptions.Item>
          <Descriptions.Item label="浏览器环境">
            <AccountBrowserEnvironment
              accounts={executableParticipantAccounts}
            />
          </Descriptions.Item>
          <Descriptions.Item label="关注概率">
            {formatPercent(settings.followProbability)}
          </Descriptions.Item>
        </Descriptions>
      ),
      onOk: async () => {
        await runParticipants(executableParticipantAccounts, "target_follow");
      },
    });
  };

  const confirmRunFollowingFeed = () => {
    if (!licenseLimits.targetEngagement) {
      message.warning("当前套餐不支持关注列表互动");
      return;
    }
    const settings = normalizeTargetSettings(form.getFieldsValue(true));
    if (!settings.followingFeedEnabled) {
      message.warning("请先启用关注列表互动");
      return;
    }
    if (executableParticipantAccounts.length === 0) {
      message.warning("没有可执行的参与账号");
      return;
    }
    Modal.confirm({
      title: "确认立即执行关注列表互动",
      okText: "确认执行",
      cancelText: "取消",
      content: (
        <Descriptions size="small" column={1} bordered style={{ marginTop: 12 }}>
          <Descriptions.Item label="参与账号">
            {executableParticipantAccounts.map((account) => account.id).join(", ")}
          </Descriptions.Item>
          <Descriptions.Item label="观看时长">
            {settings.followingBrowseMinutes.join(" - ")} 分钟
          </Descriptions.Item>
          <Descriptions.Item label="点赞概率">
            {formatPercent(settings.followingLikeProbability)}
          </Descriptions.Item>
          <Descriptions.Item label="转发">
            {settings.followingRepostEnabled
              ? `开启，概率 ${formatPercent(settings.followingRepostProbability)}`
              : "关闭"}
          </Descriptions.Item>
          <Descriptions.Item label="评论配置">
            沿用普通养号通用评论池和 AI 评论配置
          </Descriptions.Item>
        </Descriptions>
      ),
      onOk: async () => {
        await runParticipants(executableParticipantAccounts, "following_feed_engagement");
      },
    });
  };

  const runParticipants = async (
    participants: Account[],
    taskType: "target_follow" | "following_feed_engagement",
  ) => {
    setStarting(true);
    try {
      const values = normalizeTargetSettings(form.getFieldsValue(true));
      const fields = taskType === "target_follow"
        ? ["handles", "participants", "followProbability"]
        : ["participants", "followingLikeProbability", "followingRepostEnabled", "followingRepostProbability", ["followingBrowseMinutes", 0], ["followingBrowseMinutes", 1]];
      await form.validateFields(fields);
      await saveTargetEngagementSettings(values, currentPlatform);
      const accountIds = participants.map((account) => account.id);
      const result = await runPlatformTask({
        platform: currentPlatform,
        taskType,
        accountIds,
        mode: accountIds.length === 1 ? "single" : "selected",
      });
      message.success(`参与账号队列已启动，PID ${result.processId ?? "-"}`);
      await refresh();
      await onDataChanged?.();
    } catch (error) {
      message.error(formatError(error));
      throw error;
    } finally {
      setStarting(false);
    }
  };

  const confirmResetWatermark = (watermark: TargetWatermark) => {
    confirmDanger({
      title: `重置 ${watermark.ourAccount} / @${watermark.handle} 水位线`,
      content: `将删除该账号对该目标号的 ${watermark.videos} 条 target_engagements 记录，此操作不可撤销。`,
      onOk: () => {
        void resetWatermark(watermark);
      },
    });
  };

  const resetWatermark = async (watermark: TargetWatermark) => {
    const key = `${watermark.ourAccount}:${watermark.handle}`;
    setResettingKey(key);
    try {
      const result = await resetTargetWatermark({
        accountId: watermark.ourAccount,
        handle: watermark.handle,
      });
      message.success(`已删除 ${result.deletedRows} 条水位线记录`);
      await refresh();
      await onDataChanged?.();
    } catch (error) {
      message.error(formatError(error));
    } finally {
      setResettingKey(undefined);
    }
  };

  const settings = normalizeTargetSettings(formValues ?? snapshot?.targetEngagement);
  const targetEntitlementReason = licenseLimits.targetEngagement
    ? undefined
    : "当前套餐不支持目标号互动";
  const runParticipantsDisabledReason = targetEntitlementReason
    ? targetEntitlementReason
    : !settings.followTaskEnabled
      ? "关注任务未启用"
      : executableParticipantAccounts.length === 0
        ? "没有可执行的参与账号"
        : undefined;
  const runFollowingFeedDisabledReason = targetEntitlementReason
    ? targetEntitlementReason
    : !settings.followingFeedEnabled
      ? "关注列表互动未启用"
      : executableParticipantAccounts.length === 0
        ? "没有可执行的参与账号"
        : undefined;

  return (
    <>
      <PageHeader
        title="目标号互动"
        description="关注任务使用目标号主页；关注列表互动使用 Following / 关注列表。"
        extra={
          <Space>
            <Button
              icon={<RefreshCw size={16} />}
              onClick={() => void refresh()}
              loading={loading}
            >
              刷新
            </Button>
            <Button
              type="primary"
              icon={<Save size={16} />}
              onClick={() => void saveSettings()}
              loading={saving}
              disabled={Boolean(targetEntitlementReason)}
            >
              保存配置
            </Button>
          </Space>
        }
      />

      <Spin spinning={loading}>
        <Row gutter={[16, 16]}>
          <Col xs={24} xl={15}>
            <Card title="目标号配置">
              <Form
                form={form}
                layout="vertical"
                requiredMark={false}
                initialValues={DEFAULT_TARGET_SETTINGS}
              >
                <Row gutter={16}>
                  <Col xs={24}>
                    <Form.Item label="评论配置">
                      <Typography.Text type="secondary">
                        关注列表互动沿用普通养号的通用评论池和评论参数；AI 评论使用全局配置。
                      </Typography.Text>
                    </Form.Item>
                  </Col>
                  <Col span={24}>
                    <Form.Item
                      name="handles"
                      label="目标账号"
                      rules={[
                        {
                          validator: (_, value?: string[]) => {
                            if (followEnabled && !(value ?? []).length) {
                              return Promise.reject(new Error("关注任务至少需要配置一个目标号"));
                            }
                            return validateHandles(value);
                          },
                        },
                      ]}
                    >
                      <Select
                        mode="tags"
                        tokenSeparators={[",", "\n", " "]}
                        placeholder="输入目标账号，支持 @ 前缀"
                      />
                    </Form.Item>
                  </Col>
                  <Col span={24}>
                    <Form.Item
                      name="participants"
                      label="参与账号"
                      extra={
                        <Button
                          type="link"
                          size="small"
                          icon={<Users size={14} />}
                          onClick={selectAllParticipants}
                          disabled={executableAccounts.length === 0}
                        >
                          全部可执行账号（{executableAccounts.length}）
                        </Button>
                      }
                      rules={[
                        { required: true, message: "请至少选择一个参与账号" },
                      ]}
                    >
                      <Select
                        mode="multiple"
                        showSearch
                        options={participantOptions}
                        placeholder="选择参与账号"
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followTaskEnabled"
                      label="关注任务开关"
                      valuePropName="checked"
                    >
                      <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followingFeedEnabled"
                      label="关注列表互动开关"
                      valuePropName="checked"
                    >
                      <Switch checkedChildren="开启" unCheckedChildren="关闭" />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followingLikeProbability"
                      label="关注列表点赞概率"
                      rules={[
                        { required: true, message: "请输入点赞概率" },
                        {
                          type: "number",
                          min: 0,
                          max: 1,
                          message: "概率必须在 0 到 1 之间",
                        },
                      ]}
                    >
                      <InputNumber
                        min={0}
                        max={1}
                        step={0.05}
                        precision={2}
                        className="full-width"
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item label="关注列表观看时长范围（分钟）" required>
                      <Space.Compact block>
                        <Form.Item name={["followingBrowseMinutes", 0]} noStyle rules={[{ required: true, type: "number", min: 0.1, message: "请输入大于 0 的时长" }]}>
                          <InputNumber min={0} step={0.5} precision={1} className="full-width" placeholder="最小" disabled={!followingFeedEnabled} />
                        </Form.Item>
                        <Form.Item name={["followingBrowseMinutes", 1]} noStyle rules={[{ required: true, type: "number", min: 0.1 }, { validator: (_, value) => value >= form.getFieldValue(["followingBrowseMinutes", 0]) ? Promise.resolve() : Promise.reject(new Error("最大时长不能小于最小时长")) }]}>
                          <InputNumber min={0} step={0.5} precision={1} className="full-width" placeholder="最大" disabled={!followingFeedEnabled} />
                        </Form.Item>
                      </Space.Compact>
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followingRepostEnabled"
                      label="关注列表转发开关"
                      valuePropName="checked"
                    >
                      <Switch
                        checkedChildren="开启"
                        unCheckedChildren="关闭"
                        disabled={!followingFeedEnabled}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followingRepostProbability"
                      label="关注列表转发概率"
                      rules={[
                        { required: true, message: "请输入转发概率" },
                        { type: "number", min: 0, max: 1, message: "概率必须在 0 到 1 之间" },
                      ]}
                    >
                      <InputNumber
                        min={0}
                        max={1}
                        step={0.05}
                        precision={2}
                        className="full-width"
                        disabled={!followingFeedEnabled || !followingRepostEnabled}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name="followProbability"
                      label="目标号关注概率"
                      rules={[
                        { required: true, message: "请输入关注概率" },
                        {
                          type: "number",
                          min: 0,
                          max: 1,
                          message: "概率必须在 0 到 1 之间",
                        },
                      ]}
                    >
                      <InputNumber
                        min={0}
                        max={1}
                        step={0.05}
                        precision={2}
                        className="full-width"
                        disabled={!followEnabled}
                      />
                    </Form.Item>
                  </Col>
                </Row>
              </Form>
            </Card>
          </Col>

          <Col xs={24} xl={9}>
            <Card title="立即执行" extra={<Target size={16} />}>
              <Space direction="vertical" size={14} className="full-width">
                <Descriptions size="small" column={1} bordered>
                  <Descriptions.Item label="关注任务状态">
                    <StatusTag
                      status={settings.followTaskEnabled ? "ok" : "warning"}
                      label={settings.followTaskEnabled ? "启用" : "关闭"}
                    />
                  </Descriptions.Item>
                  <Descriptions.Item label="目标号">
                    {settings.handles.length}
                  </Descriptions.Item>
                  <Descriptions.Item label="参与账号">
                    {settings.participants.length}
                  </Descriptions.Item>
                  <Descriptions.Item label="可执行参与账号">
                    {executableParticipantAccounts.length}
                  </Descriptions.Item>
                  <Descriptions.Item label="参与账号浏览器">
                    <AccountBrowserEnvironment
                      accounts={executableParticipantAccounts}
                      emptyText="暂无可执行参与账号"
                    />
                  </Descriptions.Item>
                  <Descriptions.Item label="评论池">
                    <Typography.Text>普通养号通用评论池 + AI 评论配置</Typography.Text>
                  </Descriptions.Item>
                </Descriptions>
                <Tooltip title={runParticipantsDisabledReason}>
                  <span>
                    <Button
                      type="primary"
                      icon={<Play size={16} />}
                      block
                      loading={starting}
                      disabled={Boolean(runParticipantsDisabledReason)}
                      onClick={confirmRunFollow}
                    >
                      执行关注任务
                    </Button>
                  </span>
                </Tooltip>
                <Tooltip title={runFollowingFeedDisabledReason}>
                  <span>
                    <Button
                      type="primary"
                      block
                      icon={<Play size={16} />}
                      loading={starting}
                      disabled={Boolean(runFollowingFeedDisabledReason)}
                      onClick={confirmRunFollowingFeed}
                    >
                      执行关注列表互动
                    </Button>
                  </span>
                </Tooltip>
              </Space>
            </Card>
          </Col>

          <Col span={24}>
            <Card title="旧版目标视频水位线（仅历史数据）">
              <Table
                rowKey={(row) => `${row.ourAccount}:${row.handle}`}
                columns={watermarkColumns(resettingKey, confirmResetWatermark)}
                dataSource={watermarks}
                pagination={{ pageSize: 10, showSizeChanger: true }}
              />
            </Card>
          </Col>

          <Col xs={24} xl={12}>
            <Card title="目标关注与历史目标互动：按账号统计" extra={<Users size={16} />}>
              <Table
                rowKey="accountId"
                columns={accountStatsColumns}
                dataSource={targetStats.byAccount}
                pagination={{ pageSize: 8 }}
                scroll={{ x: 760 }}
              />
            </Card>
          </Col>

          <Col xs={24} xl={12}>
            <Card title="目标关注与历史目标互动：按目标号统计" extra={<Target size={16} />}>
              <Table
                rowKey="handle"
                columns={handleStatsColumns}
                dataSource={targetStats.byHandle}
                pagination={{ pageSize: 8 }}
                scroll={{ x: 760 }}
              />
            </Card>
          </Col>
          {hideProcessOutput ? null : (
            <Col span={24}>
              <ProcessOutputPanel title="目标号任务输出" />
            </Col>
          )}
        </Row>
      </Spin>
    </>
  );
}

function watermarkColumns(
  resettingKey: string | undefined,
  onReset: (watermark: TargetWatermark) => void,
): ColumnsType<TargetWatermark> {
  return [
    { title: "执行账号", dataIndex: "ourAccount", width: 140 },
    {
      title: "目标号",
      dataIndex: "handle",
      width: 180,
      render: (handle: string) => <Typography.Text>@{handle}</Typography.Text>,
    },
    {
      title: "最大 video_id",
      dataIndex: "maxVideoId",
      width: 220,
      render: (value?: string) =>
        value ? <Typography.Text code>{value}</Typography.Text> : "-",
    },
    {
      title: "最新时间",
      dataIndex: "latestTs",
      width: 190,
      render: (value?: string) => value ?? "-",
    },
    { title: "视频", dataIndex: "videos", width: 80 },
    { title: "点赞", dataIndex: "likes", width: 80 },
    { title: "评论", dataIndex: "comments", width: 80 },
    {
      title: "操作",
      width: 120,
      render: (_, row) => (
        <Button
          danger
          icon={<RotateCcw size={15} />}
          loading={resettingKey === `${row.ourAccount}:${row.handle}`}
          onClick={() => onReset(row)}
        >
          重置
        </Button>
      ),
    },
  ];
}

const accountStatsColumns: ColumnsType<TargetAccountStats> = [
  { title: "账号", dataIndex: "accountId", width: 140 },
  { title: "视频", dataIndex: "videos", width: 80 },
  { title: "点赞", dataIndex: "likes", width: 80 },
  { title: "评论", dataIndex: "comments", width: 80 },
  { title: "关注", dataIndex: "follows", width: 80 },
  {
    title: "目标号",
    dataIndex: "handles",
    render: (handles: string[]) => renderTags(handles, "@"),
  },
];

const handleStatsColumns: ColumnsType<TargetHandleStats> = [
  {
    title: "目标号",
    dataIndex: "handle",
    width: 170,
    render: (handle: string) => <Typography.Text>@{handle}</Typography.Text>,
  },
  { title: "视频", dataIndex: "videos", width: 80 },
  { title: "点赞", dataIndex: "likes", width: 80 },
  { title: "评论", dataIndex: "comments", width: 80 },
  { title: "关注", dataIndex: "follows", width: 80 },
  {
    title: "执行账号",
    dataIndex: "accounts",
    render: (accounts: string[]) => renderTags(accounts),
  },
];

function renderTags(values: string[], prefix = "") {
  if (!values.length) {
    return "-";
  }
  return (
    <Space wrap size={4}>
      {values.map((value) => (
        <Tag key={value}>
          {prefix}
          {value}
        </Tag>
      ))}
    </Space>
  );
}

function normalizeTargetSettings(
  settings?: Partial<TargetEngagementSettings>,
): TargetEngagementSettings {
  const followTaskEnabled = Boolean(
    settings?.followTaskEnabled ?? settings?.follow ?? DEFAULT_TARGET_SETTINGS.followTaskEnabled,
  );
  const followingFeedEnabled = Boolean(
    settings?.followingFeedEnabled ?? DEFAULT_TARGET_SETTINGS.followingFeedEnabled,
  );
  return {
    enabled: followTaskEnabled || followingFeedEnabled,
    handles: normalizeList(settings?.handles).map(trimAtPrefix),
    participants: normalizeList(settings?.participants),
    followTaskEnabled,
    followingFeedEnabled,
    followingBrowseMinutes: [
      Number(settings?.followingBrowseMinutes?.[0] ?? DEFAULT_TARGET_SETTINGS.followingBrowseMinutes[0]),
      Number(settings?.followingBrowseMinutes?.[1] ?? DEFAULT_TARGET_SETTINGS.followingBrowseMinutes[1]),
    ],
    followingLikeProbability: Number(
      settings?.followingLikeProbability ?? DEFAULT_TARGET_SETTINGS.followingLikeProbability,
    ),
    followingRepostEnabled: Boolean(
      settings?.followingRepostEnabled ?? DEFAULT_TARGET_SETTINGS.followingRepostEnabled,
    ),
    followingRepostProbability: Number(
      settings?.followingRepostProbability ?? DEFAULT_TARGET_SETTINGS.followingRepostProbability,
    ),
    firstRunLatestN: normalizeInteger(
      settings?.firstRunLatestN,
      DEFAULT_TARGET_SETTINGS.firstRunLatestN,
    ),
    maxVideosPerRun: normalizeInteger(
      settings?.maxVideosPerRun,
      DEFAULT_TARGET_SETTINGS.maxVideosPerRun,
    ),
    likeProbability: Number(
      settings?.likeProbability ?? DEFAULT_TARGET_SETTINGS.likeProbability,
    ),
    commentProbability: Number(
      settings?.commentProbability ??
        DEFAULT_TARGET_SETTINGS.commentProbability,
    ),
    commentsFile: DEFAULT_TARGET_SETTINGS.commentsFile,
    follow: Boolean(settings?.follow ?? DEFAULT_TARGET_SETTINGS.follow),
    followProbability: Number(
      settings?.followProbability ?? DEFAULT_TARGET_SETTINGS.followProbability,
    ),
  };
}

function filterTargetParticipants(
  settings: TargetEngagementSettings,
  accountIds: Set<string>,
) {
  return {
    ...settings,
    participants: settings.participants.filter((accountId) =>
      accountIds.has(accountId),
    ),
  };
}

function filterTargetStats(
  stats: TargetStatsSummary,
  accountIds: Set<string>,
): TargetStatsSummary {
  const byAccount = stats.byAccount.filter((row) =>
    accountIds.has(row.accountId),
  );
  return {
    ...stats,
    byAccount,
    byHandle: stats.byHandle
      .map((row) => ({
        ...row,
        accounts: row.accounts.filter((accountId) => accountIds.has(accountId)),
      }))
      .filter((row) => row.accounts.length > 0),
  };
}

function normalizeList(values?: string[]) {
  return Array.from(
    new Set((values ?? []).map((value) => value.trim()).filter(Boolean)),
  );
}

function trimAtPrefix(value: string) {
  return value.trim().replace(/^@+/, "");
}

function normalizeInteger(value: unknown, fallback: number) {
  return Math.max(0, Math.trunc(Number(value ?? fallback)));
}

function validateHandles(values?: string[]) {
  const handles = normalizeList(values).map(trimAtPrefix);
  if (!handles.length) {
    return Promise.resolve();
  }
  const invalid = handles.find(
    (handle) =>
      handle.length > 24 ||
      !handle.split("").every((ch) => /[A-Za-z0-9_.]/.test(ch)),
  );
  return invalid
    ? Promise.reject(new Error(`目标号格式不合法：${invalid}`))
    : Promise.resolve();
}

function formatPercent(value: number) {
  return `${Math.round(value * 100)}%`;
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

