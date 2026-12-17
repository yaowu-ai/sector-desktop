import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Descriptions,
  Drawer,
  Empty,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Dayjs } from "dayjs";
import {
  Activity,
  Database,
  Eye,
  Heart,
  RefreshCw,
  Repeat2,
  ThumbsUp,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { usePlatformContext } from "../../../app/PlatformContext";
import { PageHeader } from "../../../components/PageHeader";
import {
  getSqliteStatus,
  queryAccountCoverage,
  loadConfig,
} from "../../../services/api";
import {
  queryProfileStatsDetail,
  queryProfileStatsHistory,
  queryProfileStatsLatest,
  queryProfileStatsSummary,
} from "../services";
import type {
  Account,
  Platform,
  ProfileStatsFilter,
  ProfileStatsSnapshot,
  ProfileStatsSummary,
  SqliteStatus,
} from "../../../services/types";

const { RangePicker } = DatePicker;

type TimeRange = [Dayjs, Dayjs] | null;
interface FilterState {
  accountId?: string;
  timeRange: TimeRange;
}

interface LatestProfileRow {
  accountId: string;
  platform: Platform;
  enabled?: boolean;
  configured: boolean;
  snapshot?: ProfileStatsSnapshot;
}

interface ActivityMatchRow {
  key: string;
  action?: string;
  text?: string;
}

interface TablePageState {
  current: number;
  pageSize: number;
}

const DEFAULT_FILTERS: FilterState = {
  timeRange: null,
};

const DEFAULT_TABLE_PAGE_SIZE = 12;
const TABLE_PAGE_SIZE_OPTIONS = [10, 12, 20, 50, 100];

const EMPTY_SUMMARY: ProfileStatsSummary = {
  accountCount: 0,
  collectedAccountCount: 0,
  recent24hCount: 0,
  successCount: 0,
  partialSuccessCount: 0,
  failedCount: 0,
  commentEvidenceAccountCount: 0,
  totalFollowing: 0,
  totalFollowers: 0,
  totalLikes: 0,
  totalLiked: 0,
  totalReposts: 0,
  repostsObservedAccountCount: 0,
  repostsIncompleteAccountCount: 0,
};

export function ProfileStatsPage() {
  const { currentPlatform } = usePlatformContext();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [sqliteStatus, setSqliteStatus] = useState<SqliteStatus | null>(null);
  const [latestSnapshots, setLatestSnapshots] = useState<
    ProfileStatsSnapshot[]
  >([]);
  const [historySnapshots, setHistorySnapshots] = useState<
    ProfileStatsSnapshot[]
  >([]);
  const [summary, setSummary] = useState<ProfileStatsSummary>(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [detailSnapshot, setDetailSnapshot] =
    useState<ProfileStatsSnapshot | null>(null);
  const [collectionPagination, setCollectionPagination] =
    useState<TablePageState>({
      current: 1,
      pageSize: DEFAULT_TABLE_PAGE_SIZE,
    });

  const platformAccounts = useMemo(
    () => accounts.filter((account) => account.platform === currentPlatform),
    [accounts, currentPlatform],
  );
  const accountOptions = useMemo(
    () =>
      platformAccounts.map((account) => ({
        value: account.id,
        label: `${account.id}${account.enabled ? "" : "（停用）"}`,
      })),
    [platformAccounts],
  );
  const latestRows = useMemo(
    () =>
      buildLatestRows(
        platformAccounts,
        latestSnapshots,
        currentPlatform,
        filters,
      ),
    [currentPlatform, filters, latestSnapshots, platformAccounts],
  );
  const detailHistory = useMemo(
    () =>
      detailSnapshot
        ? historySnapshots.filter(
            (snapshot) => snapshot.accountId === detailSnapshot.accountId,
          )
        : [],
    [detailSnapshot, historySnapshots],
  );

  const refresh = async (sourceFilters = filters) => {
    setLoading(true);
    try {
      const queryFilter = toProfileStatsFilter(currentPlatform, sourceFilters);
      const [config, sqlite, latest, history, nextSummary, coverage] = await Promise.all([
        loadConfig(),
        getSqliteStatus(),
        queryProfileStatsLatest({ ...queryFilter, limit: 10000 }),
        queryProfileStatsHistory({
          ...queryFilter,
          limit: 500,
        }),
        queryProfileStatsSummary({ platform: currentPlatform }),
        queryAccountCoverage(currentPlatform),
      ]);
      setAccounts(config.accounts);
      setSqliteStatus(sqlite);
      setLatestSnapshots(latest);
      setHistorySnapshots(history);
      setSummary({ ...nextSummary, successCount: coverage.successCount });
    } catch (error) {
      message.error(formatError(error));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh(DEFAULT_FILTERS);
  }, [currentPlatform]);

  useEffect(() => {
    setCollectionPagination((current) => ({ ...current, current: 1 }));
  }, [filters.accountId, filters.timeRange, latestRows.length]);

  const updateFilter = <K extends keyof FilterState>(
    key: K,
    value: FilterState[K],
  ) => {
    setFilters((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const resetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    void refresh(DEFAULT_FILTERS);
  };

  const openDetail = useCallback(async (snapshot: ProfileStatsSnapshot) => {
    setDetailSnapshot(snapshot);
    try {
      const detail = await queryProfileStatsDetail({ id: snapshot.id });
      if (detail) {
        setDetailSnapshot(detail);
      }
    } catch (error) {
      message.warning(`未能读取采集详情：${formatError(error)}`);
    }
  }, []);

  const latestColumns = useMemo(
    () => [
      buildSequenceColumn(collectionPagination),
      ...buildLatestColumns(
        (snapshot) => void openDetail(snapshot),
        latestRows,
      ),
    ],
    [collectionPagination, latestRows, openDetail],
  );

  const storeStatus = getProfileStoreStatus(sqliteStatus);
  const accountCount = platformAccounts.length || summary.accountCount;
  const coverageBars = useMemo(
    () => buildAccountCoverageBars(latestRows),
    [latestRows],
  );
  const collectedRowCount = latestRows.filter((row) => row.snapshot).length;

  return (
    <>
      <PageHeader
        title="成果展示"
        description="只读展示 TikTok 养号任务完成后自动采集的账号快照。"
        extra={
          <Space>
            <Button onClick={resetFilters}>清空筛选</Button>
            <Button
              type="primary"
              icon={<RefreshCw size={16} />}
              loading={loading}
              onClick={() => void refresh()}
            >
              查询
            </Button>
          </Space>
        }
      />

      <Row gutter={[16, 16]}>
        <Col span={24}>
          {sqliteStatus && !sqliteStatus.exists ? (
            <Alert
              showIcon
              type="info"
              message="成果展示记录库尚未初始化"
              description="首次完成 TikTok 养号任务后会自动生成采集快照；当前暂无数据。"
              style={{ marginBottom: 16 }}
            />
          ) : null}
          {sqliteStatus?.exists && !sqliteStatus.profileStatsSnapshots ? (
            <Alert
              showIcon
              type="info"
              message="成果展示快照表尚未创建"
              description="完成一次新版 TikTok 养号任务后会自动创建并写入快照。"
              style={{ marginBottom: 16 }}
            />
          ) : null}
          <Alert
            showIcon
            type="info"
            message="未观察到评论获赞通知不代表评论失败。"
            style={{ marginBottom: 16 }}
          />
          <Card>
            <Space direction="vertical" size={14} className="full-width">
              <Space wrap size={12}>
                <Select
                  allowClear
                  showSearch
                  placeholder="账号"
                  value={filters.accountId}
                  options={accountOptions}
                  style={{ width: 220 }}
                  onChange={(value) => updateFilter("accountId", value)}
                />
                <RangePicker
                  showTime
                  value={filters.timeRange}
                  onChange={(value) =>
                    updateFilter("timeRange", value as TimeRange)
                  }
                />
              </Space>
              <Space size={8}>
                <Database size={15} />
                <Typography.Text type="secondary">数据源</Typography.Text>
                <Typography.Text>本机采集快照库</Typography.Text>
                <Tag color={storeStatus.color}>{storeStatus.label}</Tag>
              </Space>
            </Space>
          </Card>
        </Col>

        <Col span={24}>
          <Row gutter={[16, 16]}>
            <SummaryCard
              title="TikTok 账号总数"
              value={accountCount}
              icon={<Users size={18} />}
            />
            <SummaryCard
              title="已采集账号"
              value={summary.collectedAccountCount}
              icon={<Database size={18} />}
            />
            <SummaryCard
              title="最近 24 小时采集"
              value={summary.recent24hCount}
              icon={<Activity size={18} />}
            />
            <SummaryCard
              title="采集成功"
              value={summary.successCount}
              icon={<ThumbsUp size={18} />}
            />
            <SummaryCard
              title="部分成功"
              value={summary.partialSuccessCount}
              icon={<Activity size={18} />}
            />
            <SummaryCard
              title="采集失败"
              value={summary.failedCount}
              icon={<Activity size={18} />}
            />
            <SummaryCard
              title="评论获赞证据"
              value={summary.commentEvidenceAccountCount}
              icon={<Heart size={18} />}
            />
            <SummaryCard
              title="总关注"
              value={summary.totalFollowing}
              icon={<Users size={18} />}
            />
            <SummaryCard
              title="总粉丝"
              value={summary.totalFollowers}
              icon={<Users size={18} />}
            />
            <SummaryCard
              title="总获赞"
              value={summary.totalLikes}
              icon={<ThumbsUp size={18} />}
            />
            <SummaryCard
              title="总点赞"
              value={summary.totalLiked}
              icon={<Heart size={18} />}
            />
            <SummaryCard
              title="总转发量"
              value={formatTotalProfileReposts(summary)}
              icon={<Repeat2 size={18} />}
              description="汇总已采集账号最新快照的转发视频数量。≥ 表示包含未完整加载或未确认的账号，当前值仅为已发现数量的下限；— 表示尚无可确认数据。下方统计面板仍按账号数计数。"
            />
          </Row>
        </Col>

        <Col span={24}>
          <Card
            className="profile-coverage-card"
            title="统计面板"
            extra={
              <Typography.Text type="secondary">
                已采集 {collectedRowCount} 个账号
              </Typography.Text>
            }
          >
            <p className="profile-coverage-caption">
              已采集账号中，有关注、粉丝、点赞、获赞、转发记录，以及抓到评论获赞证据的账号数；每个账号在每项中最多计 1
            </p>
            <AccountCoverageBarChart
              bars={coverageBars}
              yMax={collectedRowCount}
            />
          </Card>
        </Col>

        <Col span={24}>
          <Card title="采集详情">
            <Table
              rowKey="accountId"
              loading={loading}
              columns={latestColumns}
              dataSource={latestRows}
              locale={{
                emptyText: (
                  <Empty description="暂无采集详情。完成 TikTok 养号任务后会自动采集。" />
                ),
              }}
              pagination={{
                current: collectionPagination.current,
                pageSize: collectionPagination.pageSize,
                showSizeChanger: true,
                pageSizeOptions: TABLE_PAGE_SIZE_OPTIONS,
                onChange: (current, pageSize) =>
                  setCollectionPagination({ current, pageSize }),
              }}
              scroll={{ x: 1280 }}
            />
          </Card>
        </Col>
      </Row>

      <ProfileStatsDetailDrawer
        snapshot={detailSnapshot}
        history={detailHistory}
        onView={(nextSnapshot) => void openDetail(nextSnapshot)}
        onClose={() => setDetailSnapshot(null)}
      />
    </>
  );
}

const ACCOUNT_COVERAGE_DIMENSIONS = [
  {
    key: "commentEvidence",
    label: "评论获赞证据",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasCommentLikeEvidence(snapshot),
  },
  {
    key: "following",
    label: "关注",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasPositiveCount(snapshot.following),
  },
  {
    key: "followers",
    label: "粉丝",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasPositiveCount(snapshot.followers),
  },
  {
    key: "liked",
    label: "点赞",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasPositiveCount(snapshot.liked),
  },
  {
    key: "likes",
    label: "获赞",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasPositiveCount(snapshot.likes),
  },
  {
    key: "reposts",
    label: "转发",
    matches: (snapshot: ProfileStatsSnapshot) =>
      hasPositiveCount(snapshot.reposts) || hasPositiveCount(snapshot.repostsLoaded),
  },
] as const;

interface AccountCoverageBar {
  key: string;
  label: string;
  accounts: number;
}

function buildAccountCoverageBars(
  rows: LatestProfileRow[],
): AccountCoverageBar[] {
  const snapshots = rows
    .map((row) => row.snapshot)
    .filter((snapshot): snapshot is ProfileStatsSnapshot => Boolean(snapshot));
  return ACCOUNT_COVERAGE_DIMENSIONS.map((dimension) => ({
    key: dimension.key,
    label: dimension.label,
    accounts: snapshots.filter((snapshot) => dimension.matches(snapshot))
      .length,
  }));
}

function AccountCoverageBarChart({
  bars,
  yMax,
}: {
  bars: AccountCoverageBar[];
  yMax: number;
}) {
  const scaleMax = Math.max(yMax, ...bars.map((bar) => bar.accounts), 1);
  const ticks = buildCoverageAxisTicks(scaleMax);

  return (
    <div className="profile-coverage-chart">
      <div className="profile-coverage-chart-y-title" aria-label="账号数">
        <span>账</span>
        <span>号</span>
        <span>数</span>
      </div>
      <div className="profile-coverage-chart-plot">
        <div className="profile-coverage-chart-axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ bottom: `${(tick / scaleMax) * 100}%` }}>
              {tick}
            </span>
          ))}
        </div>
        <div className="profile-coverage-chart-grid" aria-hidden="true">
          {ticks.map((tick) => (
            <span
              key={tick}
              style={{ bottom: `${(tick / scaleMax) * 100}%` }}
            />
          ))}
        </div>
        <div
          className="profile-coverage-chart-bars"
          role="img"
          aria-label={bars
            .map((bar) => `${bar.label} ${bar.accounts} 个账号`)
            .join("，")}
        >
          {bars.map((bar) => {
            const ratio = bar.accounts / scaleMax;
            const height = `${ratio * 100}%`;
            return (
              <div key={bar.key} className="profile-coverage-chart-col">
                <div className="profile-coverage-chart-track">
                  <div
                    className={
                      bar.accounts > 0
                        ? "profile-coverage-chart-bar"
                        : "profile-coverage-chart-bar is-empty"
                    }
                    style={{ height }}
                    title={`${bar.label}：${bar.accounts} 个账号`}
                  />
                  <span
                    className={
                      bar.accounts > 0
                        ? "profile-coverage-chart-value"
                        : "profile-coverage-chart-value is-empty"
                    }
                    style={{ bottom: height }}
                  >
                    {bar.accounts}
                  </span>
                </div>
                <div className="profile-coverage-chart-label">{bar.label}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function buildCoverageAxisTicks(max: number) {
  if (max <= 1) return [0, 1];
  if (max === 2) return [0, 1, 2];
  return [0, Math.round(max / 2), max];
}

function hasPositiveCount(value?: number) {
  return (value ?? 0) > 0;
}

function hasCommentLikeEvidence(snapshot: ProfileStatsSnapshot) {
  return (
    snapshot.commentPublishEvidence === "observed" ||
    Boolean(snapshot.activityHasLikedYourComment)
  );
}

function SummaryCard({
  title,
  value,
  icon,
  description,
}: {
  title: string;
  value: number | string;
  icon: ReactNode;
  description?: string;
}) {
  return (
    <Col xs={24} sm={12} lg={8} xl={6}>
      <Card>
        <Space
          align="start"
          className="full-width"
          style={{ justifyContent: "space-between" }}
        >
          <Tooltip title={description}>
            <Statistic title={title} value={value} />
          </Tooltip>
          {icon}
        </Space>
      </Card>
    </Col>
  );
}

function ProfileStatsDetailDrawer({
  snapshot,
  history,
  onView,
  onClose,
}: {
  snapshot: ProfileStatsSnapshot | null;
  history: ProfileStatsSnapshot[];
  onView(snapshot: ProfileStatsSnapshot): void;
  onClose(): void;
}) {
  const matches = useMemo(
    () => parseActivityMatches(snapshot?.activityMatchesJson),
    [snapshot?.activityMatchesJson],
  );

  return (
    <Drawer
      width={760}
      title={snapshot ? `${snapshot.accountId} 采集详情` : "采集详情"}
      open={Boolean(snapshot)}
      onClose={onClose}
    >
      {snapshot ? (
        <Space direction="vertical" size={16} className="full-width">
          <Descriptions column={2} size="small" bordered>
            <Descriptions.Item label="账号">
              {snapshot.accountId}
            </Descriptions.Item>
            <Descriptions.Item label="主页名">
              {snapshot.handle ? `@${snapshot.handle}` : "-"}
            </Descriptions.Item>
            <Descriptions.Item label="关注数">
              {formatNumber(snapshot.following)}
            </Descriptions.Item>
            <Descriptions.Item label="粉丝数">
              {formatNumber(snapshot.followers)}
            </Descriptions.Item>
            <Descriptions.Item label="主页获赞">
              {formatNumber(snapshot.likes)}
            </Descriptions.Item>
            <Descriptions.Item label="点赞视频">
              {formatNumber(snapshot.liked)}
            </Descriptions.Item>
            <Descriptions.Item label="已点赞加载">
              {formatLikedCompleteness(snapshot)}
            </Descriptions.Item>
            <Descriptions.Item label="转发记录">
              {formatProfileReposts(snapshot)}
            </Descriptions.Item>
            <Descriptions.Item label="转发采集状态">
              {profileRepostStatusLabel(snapshot.repostsStatus)}
            </Descriptions.Item>
            <Descriptions.Item label="评论获赞证据">
              {formatCommentEvidence(snapshot)}
            </Descriptions.Item>
            <Descriptions.Item label="通知状态">
              {snapshot.activityStatus ?? "-"}
            </Descriptions.Item>
            <Descriptions.Item label="通知范围">
              {snapshot.activityScope ?? "-"}
            </Descriptions.Item>
            <Descriptions.Item label="采集状态">
              {formatCollectionStatus(snapshot.status, snapshot.error)}
            </Descriptions.Item>
            <Descriptions.Item label="采集时间">
              {formatDateTime(snapshot.collectedAt)}
            </Descriptions.Item>
            <Descriptions.Item label="关联任务" span={2}>
              {snapshot.taskRunId ?? "-"}
            </Descriptions.Item>
            <Descriptions.Item label="失败原因" span={2}>
              {snapshot.error ?? "-"}
            </Descriptions.Item>
          </Descriptions>

          <Card size="small" title="评论获赞通知证据">
            <Table
              size="small"
              rowKey="key"
              columns={activityMatchColumns}
              dataSource={matches}
              pagination={false}
              locale={{
                emptyText: (
                  <Empty description="未观察到评论获赞通知；这不代表评论失败。" />
                ),
              }}
            />
          </Card>

          <Card size="small" title="该账号历史快照">
            <Table
              size="small"
              rowKey="id"
              columns={buildHistoryColumns(onView)}
              dataSource={history}
              pagination={{ pageSize: 6 }}
              scroll={{ x: 1260 }}
            />
          </Card>
        </Space>
      ) : null}
    </Drawer>
  );
}

function buildSequenceColumn(page: TablePageState) {
  return {
    title: "序号",
    width: 70,
    fixed: "left" as const,
    align: "center" as const,
    render: (_: unknown, __: unknown, index: number) =>
      (page.current - 1) * page.pageSize + index + 1,
  };
}

function buildLatestColumns(
  onView: (snapshot: ProfileStatsSnapshot) => void,
  rows: LatestProfileRow[],
): ColumnsType<LatestProfileRow> {
  const notificationFilters = Array.from(
    new Set(rows.map((row) => getNotificationFilterValue(row.snapshot))),
  ).map((value) => ({
    text: value,
    value,
  }));

  return [
    {
      title: "账号",
      dataIndex: "accountId",
      width: 160,
      fixed: "left",
      render: (accountId: string, row) => (
        <Space size={6}>
          <Typography.Text strong>{accountId}</Typography.Text>
          {row.configured && row.enabled === false ? <Tag>停用</Tag> : null}
        </Space>
      ),
    },
    {
      title: "主页名",
      width: 150,
      render: (_, row) =>
        row.snapshot?.handle ? `@${row.snapshot.handle}` : "-",
    },
    {
      title: "关注数",
      width: 110,
      sorter: (left, right) =>
        compareOptionalNumbers(
          left.snapshot?.following,
          right.snapshot?.following,
        ),
      render: (_, row) => formatNumber(row.snapshot?.following),
    },
    {
      title: "粉丝数",
      width: 110,
      sorter: (left, right) =>
        compareOptionalNumbers(
          left.snapshot?.followers,
          right.snapshot?.followers,
        ),
      render: (_, row) => formatNumber(row.snapshot?.followers),
    },
    {
      title: "主页获赞",
      width: 100,
      sorter: (left, right) =>
        compareOptionalNumbers(left.snapshot?.likes, right.snapshot?.likes),
      render: (_, row) => formatNumber(row.snapshot?.likes),
    },
    {
      title: "点赞视频",
      width: 100,
      sorter: (left, right) =>
        compareOptionalNumbers(left.snapshot?.liked, right.snapshot?.liked),
      render: (_, row) => formatNumber(row.snapshot?.liked),
    },
    {
      title: "转发记录",
      width: 160,
      render: (_, row) => formatProfileReposts(row.snapshot),
    },
    {
      title: "评论获赞证据",
      width: 140,
      filters: [
        { text: "有证据", value: "有证据" },
        { text: "未观察到", value: "未观察到" },
        { text: "未采集", value: "未采集" },
      ],
      onFilter: (value, row) =>
        getCommentEvidenceFilterValue(row.snapshot) === String(value),
      render: (_, row) =>
        row.snapshot ? formatCommentEvidence(row.snapshot) : "-",
    },
    {
      title: "已点赞完整性",
      width: 130,
      filters: [
        { text: "完整", value: "完整" },
        { text: "不完整", value: "不完整" },
        { text: "未知", value: "未知" },
        { text: "未采集", value: "未采集" },
      ],
      onFilter: (value, row) =>
        getLikedCompletenessFilterValue(row.snapshot) === String(value),
      render: (_, row) =>
        row.snapshot ? formatLikedCompleteness(row.snapshot) : "-",
    },
    {
      title: "通知状态",
      width: 150,
      filters: notificationFilters,
      onFilter: (value, row) =>
        getNotificationFilterValue(row.snapshot) === String(value),
      render: (_, row) => row.snapshot?.activityStatus ?? "-",
    },
    {
      title: "采集状态",
      width: 130,
      filters: [
        { text: "成功", value: "成功" },
        { text: "部分成功", value: "部分成功" },
        { text: "失败", value: "失败" },
        { text: "未采集", value: "未采集" },
      ],
      onFilter: (value, row) =>
        getCollectionStatusFilterValue(row.snapshot) === String(value),
      render: (_, row) =>
        row.snapshot ? (
          formatCollectionStatus(row.snapshot.status, row.snapshot.error)
        ) : (
          <Tag>未采集</Tag>
        ),
    },
    {
      title: "最近采集时间",
      width: 180,
      render: (_, row) => formatDateTime(row.snapshot?.collectedAt),
    },
    {
      title: "失败原因",
      width: 220,
      render: (_, row) => row.snapshot?.error ?? "-",
    },
    {
      title: "关联任务",
      width: 180,
      render: (_, row) => row.snapshot?.taskRunId ?? "-",
    },
    {
      title: "操作",
      fixed: "right",
      width: 132,
      align: "center",
      render: (_, row) => (
        <div style={{ padding: "0 8px" }}>
          <Button
            size="small"
            icon={<Eye size={14} />}
            disabled={!row.snapshot}
            style={{ minWidth: 92 }}
            onClick={() => row.snapshot && onView(row.snapshot)}
          >
            查看详情
          </Button>
        </div>
      ),
    },
  ];
}

function buildHistoryColumns(
  onView: (snapshot: ProfileStatsSnapshot) => void,
): ColumnsType<ProfileStatsSnapshot> {
  return [
    { title: "账号", dataIndex: "accountId", width: 150, fixed: "left" },
    {
      title: "主页名",
      width: 150,
      render: (_, row) => (row.handle ? `@${row.handle}` : "-"),
    },
    {
      title: "关注数",
      width: 110,
      render: (_, row) => formatNumber(row.following),
    },
    {
      title: "粉丝数",
      width: 110,
      render: (_, row) => formatNumber(row.followers),
    },
    {
      title: "主页获赞",
      width: 100,
      render: (_, row) => formatNumber(row.likes),
    },
    {
      title: "点赞视频",
      width: 100,
      render: (_, row) => formatNumber(row.liked),
    },
    {
      title: "转发记录",
      width: 160,
      render: (_, row) => formatProfileReposts(row),
    },
    {
      title: "评论获赞证据",
      width: 140,
      render: (_, row) => formatCommentEvidence(row),
    },
    {
      title: "已点赞完整性",
      width: 130,
      render: (_, row) => formatLikedCompleteness(row),
    },
    {
      title: "通知状态",
      width: 150,
      render: (_, row) => row.activityStatus ?? "-",
    },
    {
      title: "采集状态",
      width: 130,
      render: (_, row) => formatCollectionStatus(row.status, row.error),
    },
    {
      title: "采集时间",
      width: 180,
      render: (_, row) => formatDateTime(row.collectedAt),
    },
    {
      title: "关联任务",
      dataIndex: "taskRunId",
      width: 180,
      render: (value) => value ?? "-",
    },
    {
      title: "失败原因",
      dataIndex: "error",
      width: 220,
      render: (value) => value ?? "-",
    },
    {
      title: "操作",
      fixed: "right",
      width: 132,
      align: "center",
      render: (_, row) => (
        <div style={{ padding: "0 8px" }}>
          <Button
            size="small"
            icon={<Eye size={14} />}
            style={{ minWidth: 92 }}
            onClick={() => onView(row)}
          >
            查看详情
          </Button>
        </div>
      ),
    },
  ];
}

const activityMatchColumns: ColumnsType<ActivityMatchRow> = [
  {
    title: "动作",
    dataIndex: "action",
    width: 220,
    render: (value) => value ?? "-",
  },
  {
    title: "通知文本",
    dataIndex: "text",
    render: (value) => value ?? "-",
  },
];

function buildLatestRows(
  accounts: Account[],
  snapshots: ProfileStatsSnapshot[],
  platform: Platform,
  filters: FilterState,
) {
  const snapshotsByAccount = new Map(
    snapshots.map((snapshot) => [snapshot.accountId, snapshot]),
  );
  const rows: LatestProfileRow[] = accounts.map((account) => ({
    accountId: account.id,
    platform: account.platform,
    enabled: account.enabled,
    configured: true,
    snapshot: snapshotsByAccount.get(account.id),
  }));

  for (const snapshot of snapshots) {
    if (!rows.some((row) => row.accountId === snapshot.accountId)) {
      rows.push({
        accountId: snapshot.accountId,
        platform,
        configured: false,
        snapshot,
      });
    }
  }

  return rows
    .filter((row) => !filters.accountId || row.accountId === filters.accountId)
    .sort((left, right) => {
      const leftTs = left.snapshot?.collectedAt ?? "";
      const rightTs = right.snapshot?.collectedAt ?? "";
      return (
        rightTs.localeCompare(leftTs) ||
        left.accountId.localeCompare(right.accountId)
      );
    });
}

function toProfileStatsFilter(
  platform: Platform,
  filters: FilterState,
): ProfileStatsFilter {
  return {
    platform,
    accountId: filters.accountId,
    startTs: filters.timeRange?.[0]?.toISOString(),
    endTs: filters.timeRange?.[1]?.toISOString(),
  };
}

function compareOptionalNumbers(left?: number, right?: number) {
  if (left === undefined || left === null) {
    return right === undefined || right === null ? 0 : 1;
  }
  if (right === undefined || right === null) return -1;
  return left - right;
}

function getCommentEvidenceFilterValue(snapshot?: ProfileStatsSnapshot) {
  if (!snapshot) return "未采集";
  return hasCommentLikeEvidence(snapshot) ? "有证据" : "未观察到";
}

function getLikedCompletenessFilterValue(snapshot?: ProfileStatsSnapshot) {
  if (!snapshot) return "未采集";
  if (snapshot?.likedComplete === true) return "完整";
  if (snapshot?.likedComplete === false) return "不完整";
  return "未知";
}

function getNotificationFilterValue(snapshot?: ProfileStatsSnapshot) {
  return snapshot ? snapshot.activityStatus || "未知" : "未采集";
}

function getCollectionStatusFilterValue(snapshot?: ProfileStatsSnapshot) {
  if (!snapshot) return "未采集";
  if (snapshot.status === "success") return "成功";
  if (snapshot.status === "partial_success" || snapshot.status === "partial") {
    return "部分成功";
  }
  if (snapshot.status === "failed" || snapshot.status === "error") {
    return "失败";
  }
  return "未知";
}

function formatNumber(value?: number) {
  return value === undefined || value === null ? "-" : value.toLocaleString();
}

function formatDateTime(value?: string) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const datePart = [
    date.getFullYear(),
    padDatePart(date.getMonth() + 1),
    padDatePart(date.getDate()),
  ].join("-");
  const timePart = [
    padDatePart(date.getHours()),
    padDatePart(date.getMinutes()),
    padDatePart(date.getSeconds()),
  ].join(":");
  return `${datePart} ${timePart}`;
}

function padDatePart(value: number) {
  return String(value).padStart(2, "0");
}

function formatCollectionStatus(status: string, error?: string) {
  if (status === "success") {
    return <Tag color="green">成功</Tag>;
  }
  if (status === "partial_success" || status === "partial") {
    return <Tag color="gold">部分成功</Tag>;
  }
  if (status === "failed" || status === "error") {
    return <Tag color="red">失败</Tag>;
  }
  return <Tag>{status || "未知"}</Tag>;
}

function formatLikedCompleteness(snapshot: ProfileStatsSnapshot) {
  if (snapshot.likedComplete === true) {
    return <Tag color="green">完整</Tag>;
  }
  if (snapshot.likedComplete === false) {
    return <Tag color="gold">不完整</Tag>;
  }
  return <Tag>未知</Tag>;
}

function formatProfileReposts(snapshot?: ProfileStatsSnapshot) {
  if (!snapshot?.repostsStatus) return "-";
  if (snapshot.repostsComplete === true && typeof snapshot.reposts === "number") {
    return <Tag color={snapshot.reposts > 0 ? "green" : undefined}>{snapshot.reposts} 条</Tag>;
  }
  if (hasPositiveCount(snapshot.repostsLoaded)) {
    return <Tooltip title="已确认有转发记录；列表未确认全部加载，不能作为视频总数。">
      <Tag color="green">已发现 {snapshot.repostsLoaded} 条</Tag>
    </Tooltip>;
  }
  return <Tooltip title={profileRepostStatusLabel(snapshot.repostsStatus)}><Tag color="gold">未确认</Tag></Tooltip>;
}

function formatTotalProfileReposts(summary: ProfileStatsSummary): string | number {
  if (!(summary.repostsObservedAccountCount > 0)) return "—";
  return summary.repostsIncompleteAccountCount > 0
    ? `≥ ${summary.totalReposts.toLocaleString()}`
    : summary.totalReposts;
}

function profileRepostStatusLabel(status?: string) {
  const labels: Record<string, string> = {
    complete: "列表已完整加载", empty: "转发列表为空", tab_absent: "主页已加载，无转发标签",
    loaded_list_stable: "已读取记录，未确认全部加载", timeout: "读取超时，结果未确认",
    blocked: "页面验证或加载异常", ui_unavailable: "未能读取转发页面",
    tab_unavailable: "未能定位转发标签", tab_disappeared: "读取期间转发标签消失",
    profile_unavailable: "未能确认账号主页",
  };
  return status ? labels[status] ?? status : "未采集";
}

function formatCommentEvidence(snapshot: ProfileStatsSnapshot) {
  if (hasCommentLikeEvidence(snapshot)) {
    return <Tag color="green">有证据</Tag>;
  }
  return <Tag>未观察到</Tag>;
}

function parseActivityMatches(value?: string): ActivityMatchRow[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item, index) => ({
      key: String(index),
      action: typeof item?.action === "string" ? item.action : undefined,
      text: typeof item?.text === "string" ? item.text : undefined,
    }));
  } catch {
    return [];
  }
}

function getProfileStoreStatus(status: SqliteStatus | null) {
  if (!status) {
    return { label: "检查中", color: "default" };
  }
  if (!status.exists) {
    return { label: "未初始化", color: "default" };
  }
  if (!status.profileStatsSnapshots) {
    return { label: "未创建快照表", color: "gold" };
  }
  return { label: "可用", color: "green" };
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

