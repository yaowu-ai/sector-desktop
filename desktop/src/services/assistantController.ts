import { invoke } from '@tauri-apps/api/core'
import { requestAssistantAnswer, requestAssistantTurn, stoppedError } from './assistantApi'
import { ASSISTANT_TOOL_NAMES } from './assistantTypes'
import type {
  AskAssistantParams, AssistantAnswer, AssistantContext, AssistantMessage, AssistantScope, AssistantToolCall, AssistantToolResult,
} from './assistantTypes'

const MAX_MESSAGES = 20
const MAX_HISTORY_CHARS = 150_000
const MAX_HISTORY_BYTES = 220_000
const MAX_ROUNDS = 3
const MAX_CALLS = 6
const TOTAL_TIMEOUT_MS = 120_000
const TOOL_BYTES = 32_000
const ARGUMENT_KEYS = new Set(['startTs', 'endTs', 'accountId', 'runId', 'keyword', 'status', 'limit', 'dataset', 'action', 'recordStatus', 'groupBy', 'cursor', 'recordId', 'contentOffset'])
const TOOL_LABELS = {
  get_warmup_summary: '正在统计执行记录…', list_warmup_runs: '正在查询执行明细…',
  get_run_details: '正在查看执行阶段…', search_execution_logs: '正在查找相关日志…',
  list_execution_records: '正在读取执行记录明细…', summarize_execution_records: '正在统计完整查询范围…',
  get_execution_record: '正在读取单条执行详情…', get_execution_log_details: '正在读取日志详情…',
}

/** 默认可查询本机全部保留记录；日期只由明确问题或页面筛选提供。 */
export function createDefaultAssistantScope(_now?: Date): AssistantScope {
  return {}
}

/** 有界只读工具循环；仅成功回答返回新history，异常不会污染上一轮。 */
export async function askAssistant(params: AskAssistantParams): Promise<AssistantAnswer> {
  validateQuestion(params)
  const fixedParams = { ...params, scope: { ...params.scope } }
  const previous = splitHistory(params.history ?? [])
  const active: AssistantMessage[] = [{ role: 'user', content: params.question.trim() }]
  const results: AssistantToolResult[] = []
  const deadline = analysisDeadline(params.signal)
  try {
    return await executeRounds({ params: fixedParams, previous, active, results, signal: deadline.signal,
      context: { evidenceVersion: 2, now: new Date().toISOString(), timezoneOffsetMinutes: new Date().getTimezoneOffset(), scope: fixedParams.scope } })
  } catch (error) {
    if (params.signal?.aborted) throw stoppedError()
    if (deadline.signal.aborted) throw new Error('本次分析耗时过长，请缩小查询范围后重试')
    throw error
  } finally { deadline.dispose() }
}

interface RoundState {
  context: AssistantContext
  params: AskAssistantParams
  previous: AssistantMessage[][]
  active: AssistantMessage[]
  results: AssistantToolResult[]
  signal: AbortSignal
}

async function executeRounds(state: RoundState): Promise<AssistantAnswer> {
  let calls = 0
  const queried = new Set<string>()
  for (let round = 0; round < MAX_ROUNDS; round++) {
    assertActive(state.signal)
    state.params.onProgress?.(round ? '正在整理查询结果…' : '正在分析问题…')
    const response = await requestAssistantTurn({ session: state.params.session, apiBaseUrl: state.params.apiBaseUrl,
      context: state.context,
      messages: fitMessages(state.previous, state.active), signal: state.signal,
      ...(state.params.onAnswerDelta ? { analysisOnly: true } : {}) })
    assertActive(state.signal)
    if (!response.toolCalls.length) return state.params.onAnswerDelta ? streamAnswer(state) : completeAnswer(state, response.content)
    const batch = validateCallBatch(response.toolCalls, state.params.scope)
    const toolCalls = batch.filter(call => {
      const key = JSON.stringify([call.name, Object.keys(call.arguments).sort().map(key => [key, call.arguments[key]])])
      if (queried.has(key)) return false
      queried.add(key); return true
    })
    if (!toolCalls.length) return stopPlanning(state, '已阻止重复查询；基于已有依据回答，未自动重试。')
    if (calls + toolCalls.length > MAX_CALLS) return stopPlanning(state, '已达到每问6次本地查询预算；未继续采集的数据不能视为完整明细。')
    calls += toolCalls.length
    state.active.push({ role: 'assistant', content: response.content, toolCalls })
    for (const call of toolCalls) await executeTool({ state, call })
    if (calls === MAX_CALLS) break
  }
  return stopPlanning(state, '已达到每问3次规划请求或6次本地查询预算；只根据已有依据回答。')
}

function stopPlanning(state: RoundState, warning: string): Promise<AssistantAnswer> {
  // One final answer request is reserved; provider errors are never retried.
  for (const message of state.active) {
    if (message.role !== 'tool') continue
    const result = JSON.parse(message.content) as AssistantToolResult
    result.coverage.warnings = [...result.coverage.warnings, warning]
    message.content = JSON.stringify(result)
  }
  for (const result of state.results) result.coverage.warnings.push(warning)
  if (!state.params.onAnswerDelta) throw new Error(warning)
  return streamAnswer(state)
}

function completeAnswer(state: RoundState, content: string): AssistantAnswer {
  if (!content.trim()) throw new Error('助手没有返回回答，请重试或调整问题')
  return commitAnswer(state, content, groundedResults(state))
}

function groundedResults(state: RoundState) {
  const cached = state.results.length ? [] : historicalResults(fitMessages(state.previous, state.active), state.params.scope)
  if (!state.results.length && !cached.length) {
    throw new Error('本次回答缺少当前范围的可核验数据，请重试以查询执行记录')
  }
  return state.results.length ? state.results : cached
}

async function streamAnswer(state: RoundState) {
  const results = groundedResults(state)
  const messages = fitMessages(state.previous, state.active)
  assertActive(state.signal)
  state.params.onAnswerStart?.()
  assertActive(state.signal)
  const content = await requestAssistantAnswer({ session: state.params.session, apiBaseUrl: state.params.apiBaseUrl,
    context: state.context,
    messages, signal: state.signal, onDelta: delta => {
      assertActive(state.signal)
      state.params.onAnswerDelta?.(delta)
    } })
  assertActive(state.signal)
  if (!content.trim()) throw new Error('助手没有返回回答，请重试或调整问题')
  return commitAnswer(state, content, results)
}

function commitAnswer(state: RoundState, content: string, results: AssistantToolResult[]): AssistantAnswer {
  state.active.push({ role: 'assistant', content })
  return { answer: content, history: fitMessages(state.previous, state.active), results }
}

function historicalResults(messages: AssistantMessage[], scope: AssistantScope) {
  let calls = new Map<string, AssistantToolCall>()
  const results = new Map<string, AssistantToolResult>()
  for (const message of messages) {
    if (message.role === 'assistant') calls = new Map((message.toolCalls ?? []).map(call => [call.id, call]))
    if (message.role !== 'tool') continue
    const call = calls.get(message.toolCallId)
    if (!call) continue
    calls.delete(message.toolCallId)
    try {
      const value = JSON.parse(message.content) as AssistantToolResult
      const args = normalizedArguments(call, {})
      validateToolResult({ value, tool: call.name, args })
      if (!historicalScopeMatches(value.scope, scope)) continue
      const key = JSON.stringify([call.name, Object.keys(args).sort().map(name => [name, args[name]])])
      results.set(key, { ...value, coverage: { ...value.coverage,
        warnings: [...new Set([...value.coverage.warnings, '引用上轮查询结果，未重新查询'])] } })
    } catch { /* 无效的旧结果不能作为本轮回答依据。 */ }
  }
  return [...results.values()]
}

function historicalScopeMatches(actual: AssistantScope, requested: AssistantScope) {
  if (requested.startTs !== undefined) {
    return actual.startTs === requested.startTs && actual.endTs === requested.endTs && actual.accountId === requested.accountId
  }
  return requested.accountId === undefined || actual.accountId === requested.accountId
}

function validateCallBatch(calls: AssistantToolCall[], scope: AssistantScope) {
  const pendingIds = new Set<string>()
  return calls.map(call => {
    if (pendingIds.has(call.id)) throw new Error('助手返回了重复查询标识')
    pendingIds.add(call.id)
    return { ...call, arguments: normalizedArguments(call, scope) }
  })
}

async function executeTool({ state, call }: { state: RoundState; call: AssistantToolCall }) {
  assertActive(state.signal)
  state.params.onProgress?.(TOOL_LABELS[call.name])
  const args = normalizedArguments(call, state.params.scope)
  state.params.onToolStart?.(call)
  assertActive(state.signal)
  const raw = await abortable(invoke<AssistantToolResult>('query_assistant', { request: { name: call.name, args } }), state.signal)
  assertActive(state.signal)
  const result = validateToolResult({ value: raw, tool: call.name, args })
  const content = JSON.stringify(result)
  if (new TextEncoder().encode(content).length > TOOL_BYTES) throw new Error('查询结果过大，请缩小时间范围或按账号查询')
  state.results.push(result)
  state.params.onToolResult?.(result)
  state.active.push({ role: 'tool', toolCallId: call.id, content })
}

function normalizedArguments(call: AssistantToolCall, scope: AssistantScope): Record<string, unknown> {
  if (!ASSISTANT_TOOL_NAMES.includes(call.name)) throw new Error('不支持的查询工具')
  const args = { ...call.arguments }
  if (Object.keys(args).some(key => !ARGUMENT_KEYS.has(key))) throw new Error('查询参数包含不支持的字段')
  if (args.startTs === undefined && args.endTs === undefined && scope.startTs !== undefined && scope.endTs !== undefined) {
    args.startTs = scope.startTs
    args.endTs = scope.endTs
  }
  if (args.accountId === undefined && scope.accountId) args.accountId = scope.accountId
  validateScope(args as unknown as AssistantScope)
  for (const key of ['runId', 'keyword', 'status', 'action', 'recordStatus'] as const) validateOptionalText(args, key, key === 'keyword' ? 200 : 128)
  if (args.status !== undefined && !['completed', 'failed', 'skipped', 'unfinished'].includes(String(args.status))) throw new Error('运行状态查询参数无效')
  if (args.limit !== undefined && (!Number.isInteger(args.limit) || Number(args.limit) < 1 || Number(args.limit) > 100)) throw new Error('查询数量必须在1到100之间')
  validateEvidenceArguments(call.name, args)
  if (call.name === 'get_run_details' && !args.runId) throw new Error('查看执行详情需要运行标识')
  return args
}

function validateEvidenceArguments(name: string, args: Record<string, unknown>) {
  validateOptionalText(args, 'cursor', 4096)
  if (args.dataset !== undefined && !['actions', 'videos', 'target_engagements', 'target_follows'].includes(String(args.dataset))) throw new Error('执行记录来源无效')
  if (args.groupBy !== undefined && !['action', 'status', 'detail'].includes(String(args.groupBy))) throw new Error('统计分组无效')
  if (args.recordId !== undefined && (!Number.isSafeInteger(args.recordId) || Number(args.recordId) < 1)) throw new Error('执行记录标识无效')
  if (args.contentOffset !== undefined && (!Number.isSafeInteger(args.contentOffset) || Number(args.contentOffset) < 0 || Number(args.contentOffset) > 100000000)) throw new Error('明细续读位置无效')
  if (name === 'get_execution_record' && !args.recordId) throw new Error('查看明细需要记录标识')
  if (name === 'get_execution_log_details' && !args.cursor) throw new Error('查看日志明细需要detailCursor')
}

function validateQuestion(params: AskAssistantParams) {
  assertActive(params.signal)
  if (params.session.userRole !== 1 || !params.session.accessToken) throw new Error('运营助手仅向技术人员开放')
  if (!params.question.trim() || params.question.length > 8000) throw new Error('请输入不超过8000字的问题')
  validateScope(params.scope)
}

function validateScope(scope: AssistantScope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw new Error('查询范围格式无效')
  const hasStart = scope.startTs !== undefined, hasEnd = scope.endTs !== undefined
  if (hasStart !== hasEnd) throw new Error('查询开始与结束时间必须同时提供')
  if (hasStart && parseLocalTimestamp(scope.endTs) <= parseLocalTimestamp(scope.startTs)) throw new Error('查询结束时间必须晚于开始时间')
  validateOptionalText(scope as unknown as Record<string, unknown>, 'accountId', 128)
}

function validateOptionalText(value: Record<string, unknown>, key: string, max: number) {
  const text = value[key]
  if (text !== undefined && (typeof text !== 'string' || !text.trim() || text.length > max || /[\u0000-\u001f]/.test(text))) {
    throw new Error(`查询参数${key}无效`)
  }
}

function parseLocalTimestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(value)) throw new Error('查询时间格式无效')
  const date = new Date(value)
  if (!Number.isFinite(date.getTime()) || localTimestamp(date) !== value.slice(0, 19)) throw new Error('查询时间无效')
  return date.getTime()
}

function localTimestamp(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function splitHistory(history: AssistantMessage[]): AssistantMessage[][] {
  const turns: AssistantMessage[][] = []
  let pending = new Set<string>()
  for (const original of history) {
    const message = JSON.parse(JSON.stringify(original)) as AssistantMessage
    if (!message || !['user', 'assistant', 'tool'].includes(message.role) || typeof message.content !== 'string') throw new Error('对话记录无效，请开始新对话')
    if (message.role === 'user') {
      if (pending.size || !lastTurnCompleted(turns)) throw new Error('对话记录不完整，请开始新对话')
      turns.push([message]); continue
    }
    if (!turns.length) throw new Error('对话记录不完整，请开始新对话')
    if (message.role === 'tool') {
      if (!pending.delete(message.toolCallId)) throw new Error('查询结果缺少对应调用，请开始新对话')
    } else {
      if (pending.size) throw new Error('对话记录缺少查询结果，请开始新对话')
      pending = new Set(message.toolCalls?.map(call => call.id) ?? [])
    }
    turns[turns.length - 1].push(message)
  }
  if (pending.size || !lastTurnCompleted(turns)) throw new Error('对话记录不完整，请开始新对话')
  return turns
}

function lastTurnCompleted(turns: AssistantMessage[][]) {
  if (!turns.length) return true
  const last = turns[turns.length - 1]
  return last[last.length - 1].role === 'assistant'
}

function fitMessages(previous: AssistantMessage[][], active: AssistantMessage[]) {
  if (!withinMessageBudget(active)) throw new Error('本次查询返回的数据较多，请缩小范围或拆分问题')
  const selected: AssistantMessage[][] = []
  for (let i = previous.length - 1; i >= 0; i--) {
    if (!withinMessageBudget([...previous[i], ...selected.flat(), ...active])) break
    selected.unshift(previous[i])
  }
  return [...selected.flat(), ...active]
}

/** 保留整轮工具关联，同时给服务端消息/请求体上限预留上下文空间。 */
function withinMessageBudget(messages: AssistantMessage[]) {
  if (messages.length > MAX_MESSAGES) return false
  const serialized = JSON.stringify(messages)
  return serialized.length <= MAX_HISTORY_CHARS && new TextEncoder().encode(serialized).length <= MAX_HISTORY_BYTES
}

function validateToolResult({ value, tool, args }: {
  value: AssistantToolResult; tool: AssistantToolCall['name']; args: Record<string, unknown>
}) {
  if (!value || value.tool !== tool || !value.scope || !value.data || typeof value.data !== 'object'
    || !Array.isArray(value.evidence) || !value.coverage || !Array.isArray(value.coverage.warnings)) {
    throw new Error('本地查询返回格式无效')
  }
  validateScope(value.scope)
  if (value.scope.startTs !== args.startTs || value.scope.endTs !== args.endTs || value.scope.accountId !== args.accountId) {
    throw new Error('查询结果与请求范围不一致，请重试')
  }
  return value
}

function analysisDeadline(external?: AbortSignal) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  external?.addEventListener('abort', stop, { once: true })
  if (external?.aborted) stop()
  const timer = setTimeout(stop, TOTAL_TIMEOUT_MS)
  return { signal: controller.signal, dispose: () => {
    clearTimeout(timer); external?.removeEventListener('abort', stop)
  } }
}

function assertActive(signal?: AbortSignal) {
  if (signal?.aborted) throw stoppedError()
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  assertActive(signal)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(stoppedError())
    signal.addEventListener('abort', stop, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
