import type { AssistantScope, AssistantToolCall, AssistantToolName, AssistantToolResult } from './assistantTypes'

export type AssistantPhase = 'analyzing' | 'answering' | 'completed' | 'failed' | 'stopped'
export type AssistantStepStatus = 'running' | 'completed' | 'warning' | 'failed' | 'stopped'
export interface AssistantStep { id: string; label: string; status: AssistantStepStatus; detail?: string; tool?: AssistantToolName }
export interface AssistantEntryState {
  id: number; question: string; scope: AssistantScope; answer?: string; error?: string
  results: AssistantToolResult[]; steps: AssistantStep[]; phase: AssistantPhase; startedAt: number; endedAt?: number
}
const TOOL_LABELS: Record<AssistantToolName, string> = { get_warmup_summary: '读取普通养号统计',
  list_warmup_runs: '读取普通养号执行记录', get_run_details: '读取执行阶段详情', list_execution_records: '读取执行记录明细', summarize_execution_records: '统计完整查询范围',
  get_execution_record: '读取单条执行详情', get_execution_log_details: '读取单条日志详情', search_execution_logs: '检索相关执行日志' }

export function createAssistantEntry(id: number, question: string, scope: AssistantScope, now = Date.now()): AssistantEntryState {
  return { id, question, scope: { ...scope }, results: [], steps: [{ id: `${id}-analysis`, label: '分析问题与查询条件', status: 'running' }], phase: 'analyzing', startedAt: now }
}
export function beginAssistantTool(entry: AssistantEntryState, call: AssistantToolCall, _now = Date.now()): AssistantEntryState {
  if (entry.phase !== 'analyzing') return entry
  return { ...entry, steps: [...settleSteps(entry.steps), { id: `${entry.id}-tool-${entry.steps.length}`, label: TOOL_LABELS[call.name], tool: call.name, status: 'running' }] }
}
export function completeAssistantTool(entry: AssistantEntryState, result: AssistantToolResult, _now = Date.now()): AssistantEntryState {
  if (entry.phase !== 'analyzing') return entry
  const index = entry.steps.map(step => step.status === 'running' && step.tool === result.tool).lastIndexOf(true)
  const detail = describeResult(result)
  return { ...entry, results: [...entry.results, result], steps: entry.steps.map((step, i) => i !== index ? step : {
    ...step, status: result.coverage.truncated || result.coverage.warnings.length ? 'warning' : 'completed', detail,
  }) }
}
export function startAssistantAnswer(entry: AssistantEntryState, _now = Date.now()): AssistantEntryState {
  if (entry.phase !== 'analyzing') return entry
  return { ...entry, steps: settleSteps(entry.steps), phase: 'answering', answer: '' }
}
export function appendAssistantDelta(entry: AssistantEntryState, delta: string): AssistantEntryState {
  return entry.phase === 'answering' ? { ...entry, answer: (entry.answer ?? '') + delta } : entry
}
export function finishAssistantEntry(entry: AssistantEntryState, phase: 'completed' | 'failed' | 'stopped', error?: string, now = Date.now()): AssistantEntryState {
  return { ...entry, phase, error, endedAt: now, steps: entry.steps.map(step => step.status === 'running' ? {
    ...step, status: phase === 'completed' ? 'completed' : phase,
  } : step) }
}
function settleSteps(steps: AssistantStep[]): AssistantStep[] { return steps.map(step => step.status === 'running' ? { ...step, status: 'completed' } : step) }
function describeResult(result: AssistantToolResult) {
  const rows = result.data.records ?? result.data.groups ?? result.data.logs ?? result.data.runs ?? result.data.events
  const count = Array.isArray(rows) ? `读取 ${rows.length} 条记录` : '已读取统计结果'
  if (result.data.hasMore) return `${count}；可继续读取下一页，本页不代表全部明细`
  return result.coverage.warnings.length ? `${count}；${result.coverage.warnings[0]}` : count
}
