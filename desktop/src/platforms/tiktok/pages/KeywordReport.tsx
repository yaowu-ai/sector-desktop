import { Alert, Segmented, Select, Space, Table, Tag, Typography } from "antd";
import { useEffect, useMemo, useState } from "react";
import { queryKeywordVideos } from "../../../services/api";
import type { KeywordRunRow, KeywordVideo } from "../../../services/types";

const labels: Record<string, string> = {
  running: "未结束", ok: "成功", skip: "已跳过", error: "失败", failed: "失败",
  session_skipped: "会话跳过", session_error: "会话异常", auth_interrupted: "登录或验证中断",
  search_failed: "搜索失败", partial_search_failure: "部分搜索失败", keywords_completed: "关键词处理完毕",
  search_server_error: "TikTok 搜索服务异常",
  no_eligible_videos: "无有效视频", no_results: "无结果", results_exhausted: "结果耗尽",
  target_reached: "达到目标", duration_limit: "到达时限", duplicate: "重复跳过",
  video_mismatch: "视频身份不符", playback_unconfirmed: "未确认播放", watched: "已观看",
  player_missing: "未找到可见播放器", player_ambiguous: "无法确定主视频",
  playback_paused: "视频仍处于暂停状态", playback_blocked: "浏览器阻止播放",
  playback_buffering: "视频加载或缓冲超时", playback_stalled: "播放进度停滞",
  playback_error: "视频播放出错", playback_ended: "视频提前结束",
  playback_insufficient: "有效播放时长不足",
  video_error: "视频处理失败", unconfirmed: "未确认", threshold: "未达评论门槛",
  unavailable: "无可用评论", already_liked: "已点赞", already_attempted: "已尝试",
  button_not_found: "未找到按钮", state_unknown: "状态未知", target_changed: "视频已变化",
};
const label = (v?: string | null) => v ? labels[v] ?? v : "—";
const time = (v?: string | null) => v?.slice(0, 19).replace("T", " ") ?? "—";

export function keywordSkipDetail(detail: string) {
  try {
    const data = JSON.parse(detail);
    if (typeof data?.keyword !== "string" || typeof data.video_id !== "string" ||
        typeof data.reason !== "string" || !Object.prototype.hasOwnProperty.call(labels, data.reason)) return detail;
    const parts = [data.keyword, label(data.reason), "视频 " + data.video_id];
    if (typeof data.watched_seconds === "number" && typeof data.target_seconds === "number") {
      parts.push(`已播放 ${data.watched_seconds} / ${data.target_seconds} 秒`);
    }
    if (typeof data.visible_players === "number") parts.push(`可见播放器 ${data.visible_players} 个`);
    if (data.resume_attempted) parts.push("已尝试恢复播放");
    return parts.join(" · ");
  } catch {
    return detail;
  }
}

type Dimension = "account" | "group" | "word";
const counts = [
  { title: "有效观看", dataIndex: "videos" },
  { title: "重复跳过", dataIndex: "duplicates" },
  { title: "点赞", dataIndex: "likes" },
  { title: "关注", dataIndex: "follows" },
  { title: "评论", dataIndex: "comments" },
];

export function summarizeKeywords(rows: KeywordRunRow[], dimension: Dimension) {
  const buckets = new Map<string, {
    key: string; name: string; runs: Set<string>; failed: Set<string>;
    videos: number; duplicates: number; likes: number; follows: number; comments: number;
  }>();
  for (const row of rows) {
    const key = dimension === "group" ? row.groupId : dimension === "word" ? row.keyword ?? "" : row.accountId;
    const group = buckets.get(key) ?? {
      key, name: dimension === "group" ? row.groupName : key || "未进入搜索",
      runs: new Set<string>(), failed: new Set<string>(),
      videos: 0, duplicates: 0, likes: 0, follows: 0, comments: 0,
    };
    group.runs.add(row.runId);
    if (row.status === "error") group.failed.add(row.runId);
    group.videos += row.videos;
    group.duplicates += row.duplicates;
    group.likes += row.likes;
    group.follows += row.follows;
    group.comments += row.comments;
    buckets.set(key, group);
  }
  return [...buckets.values()].map(group => ({ ...group, runs: group.runs.size, failed: group.failed.size }));
}

export function useKeywordReport(rows: KeywordRunRow[]) {
  const [group, setGroup] = useState<string>();
  const [word, setWord] = useState<string>();
  const [source, setSource] = useState<string>();
  const [dimension, setDimension] = useState<Dimension>("account");
  const filtered = useMemo(() => rows.filter(row =>
    (!group || row.groupId === group) && (!word || row.keyword === word) && (!source || row.source === source)
  ), [rows, group, word, source]);
  const totals = useMemo(() => summarizeKeywords(filtered, dimension), [filtered, dimension]);
  const groups = new Map<string, string>();
  const words = new Set<string>();
  for (const r of rows) {
    if (!groups.has(r.groupId)) groups.set(r.groupId, r.groupName);
    if (r.keyword && (!group || group === r.groupId)) words.add(r.keyword);
  }
  const filters = <Space wrap>
    <Select placeholder="关键词组" style={{ width: 160 }} allowClear showSearch optionFilterProp="label"
      value={group} options={[...groups].map(([value, name]) => ({ value, label: name }))}
      onChange={v => { setGroup(v); setWord(undefined); }} />
    <Select placeholder="关键词" style={{ width: 190 }} allowClear showSearch
      value={word} options={[...words].map(value => ({ value, label: value }))} onChange={setWord} />
    <Select placeholder="任务来源" style={{ width: 120 }} allowClear value={source} onChange={setSource}
      options={[{ value: "manual", label: "手动" }, { value: "scheduler", label: "自动调度" }]} />
  </Space>;
  const dimensionName = { account: "账号", group: "关键词组", word: "关键词" }[dimension];
  const summary = <Space direction="vertical" className="full-width" size={14}>
    <Space wrap>
      {filters}
      <Segmented value={dimension} onChange={v => setDimension(v as Dimension)}
        options={[{ value: "account", label: "按账号" }, { value: "group", label: "按关键词组" },
          { value: "word", label: "按关键词" }]} />
    </Space>
    <Typography.Text type="secondary">
      按任务开始时间筛选，共 {new Set(filtered.map(r => r.runId)).size} 次任务，观看 {filtered.reduce((sum, r) => sum + r.videos, 0)} 条。
      {dimension === "word" && "同一任务可包含多个词，任务数按行分别去重。"}
    </Typography.Text>
    <Table rowKey="key" size="small" dataSource={totals} scroll={{ x: 780 }}
      columns={[{ title: dimensionName, dataIndex: "name" }, { title: "任务数", dataIndex: "runs" },
        { title: "失败任务", dataIndex: "failed" }, ...counts]} />
  </Space>;
  return {
    filters, filtered, summary, dimension, totals,
    reset: () => { setGroup(undefined); setWord(undefined); setSource(undefined); },
  };
}

function VideoDetails({ row }: { row: KeywordRunRow }) {
  const [videos, setVideos] = useState<KeywordVideo[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    queryKeywordVideos(row.runId, row.keyword!).then(data => {
      if (active) setVideos(data);
    }, e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [row]);
  return <Space direction="vertical" className="full-width">
    <Typography.Text copyable>{row.runId}</Typography.Text>
    <Typography.Text type="secondary">任务结束时间 {time(row.endedAt)} · 视频明细保留 7 天</Typography.Text>
    {error ? <Alert type="error" message={error} /> :
      <Table size="small" rowKey="id" loading={!videos} dataSource={videos} pagination={{ pageSize: 8 }}
        locale={{ emptyText: "未处理视频或明细已清理" }}
        columns={[
          { title: "时间", dataIndex: "ts", render: time },
          { title: "视频 ID", dataIndex: "videoId" },
          { title: "观看结果", dataIndex: "reason", render: label },
          { title: "点赞", dataIndex: "likeResult", render: label },
          { title: "关注", dataIndex: "followResult", render: label },
          { title: "评论", dataIndex: "commentResult", render: label },
        ]} />}
  </Space>;
}

export function KeywordRecords({ rows, loading }: { rows: KeywordRunRow[]; loading: boolean }) {
  return <Table<KeywordRunRow> size="small" rowKey={r => JSON.stringify([r.runId, r.keyword])}
    dataSource={rows} loading={loading} scroll={{ x: 1240 }} pagination={{ pageSize: 12 }}
    expandable={{ expandedRowRender: r => r.keyword ? <VideoDetails row={r} /> :
      <Space><Typography.Text copyable>{r.runId}</Typography.Text>任务结束时间 {time(r.endedAt)}</Space> }}
    columns={[
      { title: "开始时间", dataIndex: "startedAt", render: time, width: 175 },
      { title: "来源", render: (_, r) => r.source === "manual" ? "手动" : "自动调度" },
      { title: "账号", dataIndex: "accountId" }, { title: "关键词组", dataIndex: "groupName" },
      { title: "关键词", render: (_, r) => r.keyword ?? "未进入搜索" },
      ...counts,
      { title: "关键词结果", dataIndex: "wordReason", render: label },
      { title: "任务结果", width: 190, render: (_, r) =>
        <><Tag color={r.status === "error" ? "red" : r.status === "ok" ? "green" : "default"}>{label(r.status)}</Tag>
          {label(r.reason)}</> },
    ]} />;
}
