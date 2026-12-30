import {
  Alert,
  Button,
  Card,
  Col,
  DatePicker,
  Empty,
  Row,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import type { Dayjs } from "dayjs";
import dayjs from "dayjs";
import { Copy, Database, FilterX, PlayCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { usePlatformContext } from "../../../app/PlatformContext";
import { KeywordRecords, keywordSkipDetail, useKeywordReport } from "./KeywordReport";
import { PageHeader } from "../../../components/PageHeader";
import { AssistantAnalyzeButton, AssistantEvidenceNotice, useAssistantEvidenceNavigation } from "../../../components/assistant/AssistantPageTools";
import type { AssistantEvidence } from "../../../services/assistantTypes";
import {
  getSqliteStatus,
  loadConfig,
  queryActionLogs,
  queryFypVideoViews,
  queryKeywordRuns,
  queryTargetEngagements,
  queryTargetFollows,
} from "../../../services/api";
import type {
  Account,
  ActionLog,
  ActionLogFilter,
  FypVideoViewFilter,
  FypVideoViewRecord,
  KeywordRunRow,
  Platform,
  TargetEngagementRecord,
  TargetFollowRecord,
  TargetRecordFilter,
  SqliteStatus,
} from "../../../services/types";
import { getPlatformLabel } from "../..";

const { RangePicker } = DatePicker;

type TimeRange = [Dayjs, Dayjs] | null;

interface FilterState {
  accountId?: string;
  action?: string;
  status?: string;
  hasVideoTitle?: "true" | "false";
  videoLiked?: "true" | "false";
  videoCommented?: "true" | "false";
  timeRange: TimeRange;
}

const DEFAULT_FILTERS: FilterState = {
  timeRange: null,
};

const COMMON_ACTIONS = [
  "fyp_browse",
  "like",
  "follow",
  "comment",
  "repost",
  "target_engagement",
  "target_engage",
  "target_follow",
  "following_feed_browse",
  "target_fetch",
  "target_like",
  "target_comment",
  "target_skip",
  "target_watermark",
  "skip",
];

const COMMON_STATUSES = [
  "start",
  "ok",
  "error",
  "skip",
  "fail",
  "failed",
  "stopped",
  "empty",
  "no_new_videos",
];

const ACTION_LABELS: Record<string, string> = {
  keyword_browse: "关键词养号",
  keyword_session: "关键词养号会话",
  fyp_browse: "通用养号任务",
  like: "点赞",
  follow: "关注",
  comment: "评论",
  repost: "转发",
  target_engagement: "目标互动",
  target_engage: "目标互动",
  target_follow: "目标关注",
  following_feed_browse: "关注列表互动",
  target_fetch: "获取目标内容",
  target_like: "目标点赞",
  target_comment: "目标评论",
  target_skip: "目标跳过",
  target_watermark: "目标进度记录",
  target_result: "目标互动结果",
  target_pending: "目标待完成",
  skip: "跳过",
};

const STATUS_LABELS: Record<string, string> = {
  start: "开始",
  ok: "成功",
  success: "成功",
  error: "错误",
  fail: "失败",
  failed: "失败",
  skip: "跳过",
  skipped: "已跳过",
  stopped: "已停止",
  empty: "无数据",
  no_new_videos: "无新视频",
  pending: "待执行",
  running: "运行中",
  partial: "部分完成",
  disabled: "未开启",
};

export function ExecutionRecordPage() {
  const { currentPlatform, currentPlatformDefinition } = usePlatformContext();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [sqliteStatus, setSqliteStatus] = useState<SqliteStatus | null>(null);
  const [actionLogs, setActionLogs] = useState<ActionLog[]>([]);
  const [fypVideoViews, setFypVideoViews] = useState<FypVideoViewRecord[]>([]);
  const [targetEngagements, setTargetEngagements] = useState<
    TargetEngagementRecord[]
  >([]);
  const [targetFollows, setTargetFollows] = useState<TargetFollowRecord[]>([]);
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("action-log");
  const [keywordRows, setKeywordRows] = useState<KeywordRunRow[]>([]);
  const keyword = useKeywordReport(keywordRows);
  const [assistantEvidence, setAssistantEvidence] = useState<AssistantEvidence | null>(null);
  const refreshVersion = useRef(0);

  const actionOptions = useMemo(
    () =>
      toSelectOptions([
        ...COMMON_ACTIONS,
        ...actionLogs.map((row) => row.action),
      ], formatActionLabel),
    [actionLogs],
  );
  const statusOptions = useMemo(
    () =>
      toSelectOptions([
        ...COMMON_STATUSES,
        ...actionLogs.map((row) => row.status),
      ], formatStatusLabel),
    [actionLogs],
  );
  const accountPlatformMap = useMemo(
    () => new Map(accounts.map((account) => [account.id, account.platform])),
    [accounts],
  );
  const accountOptions = useMemo(
    () =>
      accounts
        .filter((account) => account.platform === currentPlatform)
        .map((account) => ({
          value: account.id,
          label: account.id,
        })),
    [accounts, currentPlatform],
  );
  const filteredActionLogs = useMemo(
    () =>
      actionLogs.filter((row) =>
        accountIdMatchesPlatform(
          row.accountId,
          currentPlatform,
          accountPlatformMap,
        ),
      ),
    [accountPlatformMap, actionLogs, currentPlatform],
  );
  const filteredTargetEngagements = useMemo(
    () =>
      targetEngagements.filter((row) =>
        accountIdMatchesPlatform(
          row.ourAccount,
          currentPlatform,
          accountPlatformMap,
        ),
      ),
    [accountPlatformMap, currentPlatform, targetEngagements],
  );
  const filteredTargetFollows = useMemo(
    () =>
      targetFollows.filter((row) =>
        accountIdMatchesPlatform(
          row.ourAccount,
          currentPlatform,
          accountPlatformMap,
        ),
      ),
    [accountPlatformMap, currentPlatform, targetFollows],
  );

  const refresh = async (sourceFilters = filters) => {
    const version = ++refreshVersion.current;
    setLoading(true);
    try {
      const snapshot = await loadConfig();
      const actionFilter = toActionFilter(sourceFilters, currentPlatform);
      const fypVideoFilter = toFypVideoViewFilter(
        sourceFilters,
        currentPlatform,
      );
      const targetFilter = toTargetFilter(sourceFilters, currentPlatform);
      const [
        sqlite,
        nextActionLogs,
        nextFypVideoViews,
        nextTargetEngagements,
        nextTargetFollows,
        nextKeywords,
      ] = await Promise.all([
        getSqliteStatus(),
        queryActionLogs(actionFilter),
        queryFypVideoViews(fypVideoFilter),
        queryTargetEngagements(targetFilter),
        queryTargetFollows(targetFilter),
        currentPlatform === "tiktok" ? queryKeywordRuns({
          platform: "tiktok", accountId: sourceFilters.accountId, scope: "custom",
          startTs: actionFilter.startTs, endTs: actionFilter.endTs,
        }).catch(error => { message.error(formatError(error)); return []; }) : [],
      ]);
      if (version !== refreshVersion.current) return;
      setAccounts(
        snapshot.accounts.filter((account) => account.platform === currentPlatform),
      );
      setSqliteStatus(sqlite);
      setActionLogs(nextActionLogs);
      setKeywordRows(nextKeywords);
      setFypVideoViews(nextFypVideoViews);
      setTargetEngagements(nextTargetEngagements);
      setTargetFollows(nextTargetFollows);
    } catch (error) {
      if (version === refreshVersion.current) message.error(formatError(error));
    } finally {
      if (version === refreshVersion.current) setLoading(false);
    }
  };

  useEffect(() => {
    void refresh(DEFAULT_FILTERS);
  }, [currentPlatform]);

  useAssistantEvidenceNavigation('records', ({ evidence }) => {
    const next: FilterState = { accountId: evidence.accountId,
      timeRange: evidence.startTs && evidence.endTs ? [dayjs(evidence.startTs), dayjs(evidence.endTs)] : null };
    setFilters(next);
    setActiveTab(({ actions: 'action-log', videos: 'fyp-video-views', target_engagements: 'target-engagements', target_follows: 'target-follows' } as Record<string, string>)[evidence.dataset ?? 'actions'] ?? 'action-log');
    setAssistantEvidence(evidence);
    void refresh(next);
  });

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
    keyword.reset();
    setFilters(DEFAULT_FILTERS);
    void refresh(DEFAULT_FILTERS);
  };

  const recordStoreStatus = getRecordStoreStatus(sqliteStatus);
  const goToTasks = () => {
    window.location.hash = "tasks";
  };
  const emptyText = (recordType: string) => (
    <RecordEmptyText
      recordType={recordType}
      initialized={sqliteStatus?.exists !== false}
      loading={loading}
      onRefresh={() => void refresh()}
      onGoToTasks={goToTasks}
    />
  );

  return (
    <>
      <PageHeader
        title="执行记录"
        description={`查询 ${currentPlatformDefinition.localeName} 养号任务、关键词视频明细和互动记录。`}
        extra={
          <Space>
            <AssistantAnalyzeButton accountId={filters.accountId} timeRange={filters.timeRange} />
            <Button icon={<FilterX size={16} />} onClick={resetFilters}>
              清空筛选
            </Button>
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

      <AssistantEvidenceNotice evidence={assistantEvidence} onClose={() => setAssistantEvidence(null)} />

      <Row gutter={[16, 16]}>
        <Col span={24}>
          {sqliteStatus && !sqliteStatus.exists ? (
            <Alert
              showIcon
              type="info"
              message="未初始化"
              description="尚未生成执行记录，首次运行养号任务后会自动创建记录库。"
              action={
                <Space>
                  <Button
                    size="small"
                    icon={<PlayCircle size={14} />}
                    onClick={goToTasks}
                  >
                    去运行任务
                  </Button>
                  <Button
                    size="small"
                    icon={<RefreshCw size={14} />}
                    loading={loading}
                    onClick={() => void refresh()}
                  >
                    刷新/检查数据源
                  </Button>
                </Space>
              }
              style={{ marginBottom: 16 }}
            />
          ) : null}
          <Card>
            <Space direction="vertical" size={14} className="full-width">
              <Space wrap size={12}>
                <Typography.Text type="secondary">平台</Typography.Text>
                <Tag color="blue">{getPlatformLabel(currentPlatform)}</Tag>
                <Select
                  allowClear
                  showSearch
                  placeholder="账号"
                  value={filters.accountId}
                  options={accountOptions}
                  style={{ width: 180 }}
                  onChange={(value) => updateFilter("accountId", value)}
                />
                {activeTab === "keyword" ? keyword.filters : <>
                <Select
                  allowClear
                  showSearch
                  placeholder="任务类型 / 动作"
                  value={filters.action}
                  options={actionOptions}
                  style={{ width: 190 }}
                  onChange={(value) => updateFilter("action", value)}
                />
                <Select
                  allowClear
                  showSearch
                  placeholder="状态"
                  value={filters.status}
                  options={statusOptions}
                  style={{ width: 150 }}
                  onChange={(value) => updateFilter("status", value)}
                />
                <Select
                  allowClear
                  placeholder="视频标题"
                  value={filters.hasVideoTitle}
                  options={[
                    { value: "true", label: "有标题" },
                    { value: "false", label: "无标题" },
                  ]}
                  style={{ width: 130 }}
                  onChange={(value) => updateFilter("hasVideoTitle", value)}
                />
                <Select
                  allowClear
                  placeholder="视频点赞"
                  value={filters.videoLiked}
                  options={[
                    { value: "true", label: "已点赞" },
                    { value: "false", label: "未点赞" },
                  ]}
                  style={{ width: 130 }}
                  onChange={(value) => updateFilter("videoLiked", value)}
                />
                <Select
                  allowClear
                  placeholder="视频评论"
                  value={filters.videoCommented}
                  options={[
                    { value: "true", label: "已评论" },
                    { value: "false", label: "未评论" },
                  ]}
                  style={{ width: 130 }}
                  onChange={(value) => updateFilter("videoCommented", value)}
                />
                </>}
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
                <Typography.Text>本机记录库</Typography.Text>
                <Tag color={recordStoreStatus.color}>
                  {recordStoreStatus.label}
                </Tag>
              </Space>
            </Space>
          </Card>
        </Col>

        <Col span={24}>
          <Card>
            <Tabs
              activeKey={activeTab}
              onChange={setActiveTab}
              items={[
                {
                  key: "action-log",
                  label: `动作记录 ${filteredActionLogs.length}`,
                  children: (
                    <Table
                      rowKey="id"
                      loading={loading}
                      columns={actionLogColumns}
                      dataSource={filteredActionLogs}
                      locale={{ emptyText: emptyText("执行记录") }}
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      scroll={{ x: 1120 }}
                    />
                  ),
                },
                {
                  key: "keyword",
                  label: `关键词养号 ${new Set(keyword.filtered.map(r => r.runId)).size}`,
                  children: <KeywordRecords rows={keyword.filtered} loading={loading} />,
                },
                {
                  key: "fyp-video-views",
                  label: `通用养号任务视频明细 ${fypVideoViews.length}`,
                  children: (
                    <Table
                      rowKey="id"
                      loading={loading}
                      columns={fypVideoViewColumns}
                      dataSource={fypVideoViews}
                      locale={{ emptyText: emptyText("通用养号任务视频明细") }}
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      scroll={{ x: 1520 }}
                    />
                  ),
                },
                {
                  key: "target-engagements",
                  label: `目标互动 ${filteredTargetEngagements.length}`,
                  children: (
                    <Table
                      rowKey={(row) =>
                        `${row.ourAccount}:${row.handle}:${row.videoId}:${row.ts}`
                      }
                      loading={loading}
                      columns={targetEngagementColumns}
                      dataSource={filteredTargetEngagements}
                      locale={{ emptyText: emptyText("目标互动记录") }}
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      scroll={{ x: 980 }}
                    />
                  ),
                },
                {
                  key: "target-follows",
                  label: `目标关注 ${filteredTargetFollows.length}`,
                  children: (
                    <Table
                      rowKey={(row) =>
                        `${row.ourAccount}:${row.handle}:${row.ts}`
                      }
                      loading={loading}
                      columns={targetFollowColumns}
                      dataSource={filteredTargetFollows}
                      locale={{ emptyText: emptyText("目标关注记录") }}
                      pagination={{ pageSize: 12, showSizeChanger: true }}
                      scroll={{ x: 760 }}
                    />
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </>
  );
}

function RecordEmptyText({
  recordType,
  initialized,
  loading,
  onRefresh,
  onGoToTasks,
}: {
  recordType: string;
  initialized: boolean;
  loading: boolean;
  onRefresh: () => void;
  onGoToTasks: () => void;
}) {
  const title = initialized ? `尚未生成${recordType}` : "未初始化";
  const description =
    recordType === "通用养号任务视频明细"
      ? "首次运行开启视频信息采集后的养号任务后会生成记录。"
      : "首次运行养号任务后会自动创建记录库。";

  return (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={<EmptyDescription title={title} description={description} />}
    >
      <Space>
        <Button
          size="small"
          icon={<PlayCircle size={14} />}
          onClick={onGoToTasks}
        >
          去运行任务
        </Button>
        <Button
          size="small"
          icon={<RefreshCw size={14} />}
          loading={loading}
          onClick={onRefresh}
        >
          刷新/检查数据源
        </Button>
      </Space>
    </Empty>
  );
}

function EmptyDescription({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div>
      <Typography.Text strong>{title}</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
        {description}
      </Typography.Paragraph>
    </div>
  );
}

const actionLogColumns: ColumnsType<ActionLog> = [
  {
    title: "时间",
    dataIndex: "ts",
    width: 190,
    sorter: (a, b) => a.ts.localeCompare(b.ts),
  },
  { title: "账号", dataIndex: "accountId", width: 150 },
  {
    title: "动作",
    dataIndex: "action",
    width: 170,
    render: (action: string) => (
      <Typography.Text>{formatActionLabel(action)}</Typography.Text>
    ),
  },
  {
    title: "状态",
    dataIndex: "status",
    width: 110,
    render: (status: string) => (
      <Tag color={statusColor(status)}>{formatStatusLabel(status)}</Tag>
    ),
  },
  {
    title: "详情",
    dataIndex: "detail",
    render: (detail: string, row) => (
      <Space size={8} align="start" className="full-width">
        <Typography.Paragraph
          style={{ marginBottom: 0, maxWidth: 620, whiteSpace: "pre-wrap" }}
          ellipsis={{ rows: 3, expandable: true, symbol: "展开" }}
        >
          {row.action === "keyword_browse" && row.status === "skip" && detail
            ? keywordSkipDetail(detail) : detail || "-"}
        </Typography.Paragraph>
        <Tooltip title="复制详情">
          <Button
            size="small"
            icon={<Copy size={14} />}
            disabled={!detail}
            onClick={() => void copyText(detail)}
          />
        </Tooltip>
      </Space>
    ),
  },
];

const fypVideoViewColumns: ColumnsType<FypVideoViewRecord> = [
  {
    title: "时间",
    dataIndex: "collectedAt",
    width: 190,
    sorter: (a, b) => a.collectedAt.localeCompare(b.collectedAt),
  },
  { title: "账号", dataIndex: "accountId", width: 140 },
  {
    title: "序号",
    dataIndex: "videoIndex",
    width: 120,
    sorter: (a, b) => a.videoIndex - b.videoIndex,
  },
  {
    title: "作者",
    width: 180,
    render: (_, row) => {
      const handle = row.authorHandle ? `@${row.authorHandle}` : "";
      const label = row.authorName || handle;
      return label ? (
        <Space direction="vertical" size={0}>
          <Typography.Text>{label}</Typography.Text>
          {row.authorName && handle ? (
            <Typography.Text type="secondary">{handle}</Typography.Text>
          ) : null}
        </Space>
      ) : (
        "-"
      );
    },
  },
  {
    title: "标题 / 描述",
    width: 360,
    render: (_, row) => {
      const primary = row.title || row.description;
      return (
        <Space size={8} align="start" className="full-width">
          <Typography.Paragraph
            style={{ marginBottom: 0, maxWidth: 300, whiteSpace: "pre-wrap" }}
            ellipsis={{ rows: 3, expandable: true, symbol: "展开" }}
            type={primary ? undefined : "secondary"}
          >
            {primary || "未采集到标题"}
          </Typography.Paragraph>
          <Tooltip title="复制标题">
            <Button
              size="small"
              icon={<Copy size={14} />}
              disabled={!primary}
              onClick={() => void copyText(primary, "标题已复制")}
            />
          </Tooltip>
        </Space>
      );
    },
  },
  {
    title: "视频ID",
    dataIndex: "videoId",
    width: 230,
    render: (videoId: string) =>
      videoId ? <Typography.Text code>{videoId}</Typography.Text> : "-",
  },
  {
    title: "观看",
    dataIndex: "watchSeconds",
    width: 90,
    render: (value?: number) =>
      typeof value === "number" ? `${value.toFixed(1)}s` : "-",
  },
  {
    title: "点赞",
    dataIndex: "liked",
    width: 90,
    render: (liked: boolean) => <BooleanTag value={liked} />,
  },
  {
    title: "关注",
    dataIndex: "followed",
    width: 90,
    render: (followed: boolean) => <BooleanTag value={followed} />,
  },
  {
    title: "评论",
    dataIndex: "commented",
    width: 90,
    render: (commented: boolean) => <BooleanTag value={commented} />,
  },
  {
    title: "转发",
    dataIndex: "reposted",
    width: 90,
    render: (reposted: boolean) => <BooleanTag value={reposted} />,
  },
  {
    title: "采集",
    dataIndex: "captureStatus",
    width: 130,
    render: (status: string, row) => (
      <Tooltip title={row.captureError || row.rawSource || status}>
        <Tag color={captureStatusColor(status)}>
          {captureStatusLabel(status)}
        </Tag>
      </Tooltip>
    ),
  },
  {
    title: "操作",
    width: 130,
    render: (_, row) => {
      const hasVideoUrl = Boolean(row.videoUrl);
      return (
        <Space size={8}>
          <Tooltip title={hasVideoUrl ? "复制视频链接" : "未获取链接"}>
            <Button
              size="small"
              icon={<Copy size={14} />}
              disabled={!hasVideoUrl}
              onClick={() => void copyText(row.videoUrl, "视频链接已复制")}
            />
          </Tooltip>
          {hasVideoUrl ? null : (
            <Typography.Text type="secondary">未获取链接</Typography.Text>
          )}
        </Space>
      );
    },
  },
];

const targetEngagementColumns: ColumnsType<TargetEngagementRecord> = [
  {
    title: "时间",
    dataIndex: "ts",
    width: 190,
    sorter: (a, b) => a.ts.localeCompare(b.ts),
  },
  { title: "执行账号", dataIndex: "ourAccount", width: 150 },
  {
    title: "目标号",
    dataIndex: "handle",
    width: 180,
    render: (handle: string) => <Typography.Text>@{handle}</Typography.Text>,
  },
  {
    title: "video_id",
    dataIndex: "videoId",
    width: 260,
    render: (videoId: string) =>
      videoId ? <Typography.Text code>{videoId}</Typography.Text> : "-",
  },
  {
    title: "点赞",
    dataIndex: "liked",
    width: 100,
    render: (liked: boolean) => <BooleanTag value={liked} />,
  },
  {
    title: "评论",
    dataIndex: "commented",
    width: 120,
    render: (commented: boolean) => <BooleanTag value={commented} />,
  },
];

const targetFollowColumns: ColumnsType<TargetFollowRecord> = [
  {
    title: "时间",
    dataIndex: "ts",
    width: 190,
    sorter: (a, b) => a.ts.localeCompare(b.ts),
  },
  { title: "执行账号", dataIndex: "ourAccount", width: 150 },
  {
    title: "目标号",
    dataIndex: "handle",
    width: 180,
    render: (handle: string) => <Typography.Text>@{handle}</Typography.Text>,
  },
  {
    title: "关注",
    dataIndex: "followed",
    width: 120,
    render: (followed: boolean) => <BooleanTag value={followed} />,
  },
];

function BooleanTag({ value }: { value: boolean }) {
  return <Tag color={value ? "green" : "default"}>{value ? "是" : "否"}</Tag>;
}

function toActionFilter(
  filters: FilterState,
  platform: Platform,
): ActionLogFilter {
  const [startTs, endTs] = toTimeBounds(filters.timeRange);
  return compactFilter({
    platform,
    accountId: filters.accountId,
    action: filters.action,
    status: filters.status,
    startTs,
    endTs,
    limit: 500,
  });
}

function toFypVideoViewFilter(
  filters: FilterState,
  platform: Platform,
): FypVideoViewFilter {
  const [startTs, endTs] = toTimeBounds(filters.timeRange);
  return compactFilter({
    platform,
    accountId: filters.accountId,
    startTs,
    endTs,
    hasTitle: toOptionalBoolean(filters.hasVideoTitle),
    liked: toOptionalBoolean(filters.videoLiked),
    commented: toOptionalBoolean(filters.videoCommented),
    limit: 500,
  });
}

function toTargetFilter(
  filters: FilterState,
  platform: Platform,
): TargetRecordFilter {
  const [startTs, endTs] = toTimeBounds(filters.timeRange);
  return compactFilter({
    platform,
    accountId: filters.accountId,
    startTs,
    endTs,
    limit: 500,
  });
}

function toOptionalBoolean(value?: "true" | "false") {
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  return undefined;
}

function toTimeBounds(timeRange: TimeRange) {
  if (!timeRange) {
    return [undefined, undefined] as const;
  }
  return [
    timeRange[0].format("YYYY-MM-DDTHH:mm:ss"),
    timeRange[1].format("YYYY-MM-DDTHH:mm:ss"),
  ] as const;
}

function compactFilter<T extends Record<string, unknown>>(filter: T): T {
  return Object.fromEntries(
    Object.entries(filter).filter(
      ([, value]) => value !== undefined && value !== "",
    ),
  ) as T;
}

function toSelectOptions(
  values: string[],
  formatLabel: (value: string) => string = (value) => value,
) {
  return Array.from(new Set(values.filter(Boolean)))
    .sort()
    .map((value) => ({
      value,
      label: formatLabel(value),
    }));
}

function formatActionLabel(action: string) {
  return (ACTION_LABELS[action] ?? action) || "-";
}

function formatStatusLabel(status: string) {
  return (STATUS_LABELS[status.toLowerCase()] ?? status) || "-";
}

function accountIdMatchesPlatform(
  accountId: string,
  currentPlatform: Platform,
  accountPlatformMap: Map<string, Platform>,
) {
  return inferPlatform(accountId, accountPlatformMap) === currentPlatform;
}

function inferPlatform(
  accountId: string,
  accountPlatformMap: Map<string, Platform>,
) {
  return (
    accountPlatformMap.get(accountId) ??
    (accountId.split("_")[0] as Platform | undefined)
  );
}

function getRecordStoreStatus(status: SqliteStatus | null) {
  if (!status) {
    return { label: "检测中", color: "default" };
  }
  if (!status.exists) {
    return { label: "未初始化", color: "gold" };
  }
  if (status.actionLog && status.targetEngagements && status.targetFollows) {
    return { label: "已就绪", color: "green" };
  }
  return { label: "读取异常", color: "red" };
}

function statusColor(status: string) {
  const normalized = status.toLowerCase();
  if (normalized === "ok" || normalized === "success") {
    return "green";
  }
  if (
    normalized === "error" ||
    normalized === "fail" ||
    normalized === "failed"
  ) {
    return "red";
  }
  if (normalized === "skip" || normalized === "stopped") {
    return "gold";
  }
  return "default";
}

function captureStatusColor(status: string) {
  const normalized = status.toLowerCase();
  if (normalized === "ok") {
    return "green";
  }
  if (normalized === "partial") {
    return "gold";
  }
  if (normalized === "failed" || normalized === "error") {
    return "red";
  }
  if (normalized === "disabled") {
    return "default";
  }
  return "blue";
}

function captureStatusLabel(status: string) {
  const normalized = status.toLowerCase();
  if (normalized === "ok") {
    return "已采集";
  }
  if (normalized === "partial") {
    return "部分采集";
  }
  if (normalized === "failed" || normalized === "error") {
    return "采集失败";
  }
  if (normalized === "disabled") {
    return "未开启";
  }
  return status || "-";
}

async function copyText(text: string, successMessage = "详情已复制") {
  try {
    await navigator.clipboard.writeText(text);
    message.success(successMessage);
  } catch (error) {
    message.error(formatError(error));
  }
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

