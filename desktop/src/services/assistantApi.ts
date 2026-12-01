import { getDeviceFingerprint } from './desktopApi'
import { ASSISTANT_TOOL_NAMES } from './assistantTypes'
import type { AssistantAnswerParams, AssistantTurnParams, AssistantTurnResponse, AssistantToolCall } from './assistantTypes'

const RESPONSE_BYTES = 256 * 1024
const TURN_TIMEOUT_MS = 35_000

/** 调用独立助手接口，不更新登录、任务或全局页面状态。 */
export async function requestAssistantTurn(params: AssistantTurnParams): Promise<AssistantTurnResponse> {
  assertTechnician(params)
  const request = buildRequest(params)
  const deadline = createDeadline(params.signal)
  try {
    const response = await fetch(request.url, { ...request.options, signal: deadline.signal })
    const envelope = await readEnvelope(response)
    return parseEnvelope(response, envelope)
  } catch (error) {
    if (params.signal?.aborted) throw stoppedError()
    if (deadline.signal.aborted) throw new Error('助手请求超时，请稍后重试或缩小查询范围')
    throw error instanceof Error ? error : new Error(errorMessage(error))
  } finally {
    deadline.dispose()
  }
}

/** 分析结束后读取真正的回答流；只有收到done才返回可写入历史的完整回答。 */
export async function requestAssistantAnswer(params: AssistantAnswerParams): Promise<string> {
  assertTechnician(params)
  const request = buildRequest(params, 'answer')
  const deadline = createDeadline(params.signal)
  try {
    const response = await fetch(request.url, { ...request.options, signal: deadline.signal })
    await assertAnswerStream(response)
    return await readAnswerStream(response, { ...params, signal: deadline.signal })
  } catch (error) {
    if (params.signal?.aborted) throw stoppedError()
    if (deadline.signal.aborted) throw new Error('助手请求超时，请稍后重试或缩小查询范围')
    throw error instanceof Error ? error : new Error(errorMessage(error))
  } finally { deadline.dispose() }
}

/** 客户端提前阻止无权入口；服务端仍重新读取当前角色与授权。 */
function assertTechnician(params: AssistantTurnParams) {
  if (params.signal?.aborted) throw stoppedError()
  if (params.session.userRole !== 1 || !params.session.accessToken) throw new Error('运营助手仅向技术人员开放')
}

function buildRequest(params: AssistantTurnParams, kind: 'turn' | 'answer' = 'turn') {
  const base = new URL(params.apiBaseUrl.trim())
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('助手服务地址无效')
  }
  const body = JSON.stringify({ deviceFingerprint: getDeviceFingerprint(), context: params.context, messages: params.messages,
    ...(kind === 'turn' && params.analysisOnly === true ? { analysisOnly: true } : {}) })
  if (new TextEncoder().encode(body).length > RESPONSE_BYTES) throw new Error('对话内容过大，请开始新对话或缩小查询范围')
  return { url: `${base.toString().replace(/\/+$/, '')}/assistant/${kind}`, options: {
    method: 'POST', headers: { Accept: kind === 'answer' ? 'text/event-stream' : 'application/json', 'Content-Type': 'application/json',
      Authorization: `Bearer ${params.session.accessToken}` }, body,
  } }
}

async function assertAnswerStream(response: Response) {
  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (contentType === 'application/json') {
    parseEnvelope(response, await readEnvelope(response))
    throw new Error('助手流式响应格式无效，请重试')
  }
  if (!response.ok) throw new Error(`助手请求失败（HTTP ${response.status}）`)
  if (contentType !== 'text/event-stream') throw new Error('助手流式响应格式无效，请重试')
}

interface AnswerStreamState {
  buffer: string
  content: string
  bytes: number
  done: boolean
}

async function readAnswerStream(response: Response, params: AssistantAnswerParams & { signal: AbortSignal }) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('助手流式响应不可读取，请重试')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const state: AnswerStreamState = { buffer: '', content: '', bytes: 0, done: false }
  try {
    while (!state.done) {
      const chunk = await readAnswerChunk(reader, params.signal)
      if (params.signal.aborted) throw stoppedError()
      state.bytes += chunk.value?.byteLength ?? 0
      if (state.bytes > RESPONSE_BYTES) throw new Error('助手流式响应过大，请缩小查询范围')
      state.buffer += decoder.decode(chunk.value, { stream: !chunk.done })
      consumeAnswerFrames(state, params)
      if (chunk.done && !state.done) throw new Error('回答流已中断，未收到完整结束标记，请重试')
    }
    return state.content
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

/** 本地取消同时打断悬挂读取；底层fetch/stream即使迟到也不能交付回调。 */
async function readAnswerChunk(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal) {
  if (signal.aborted) throw stoppedError()
  return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
    const stop = () => { reject(stoppedError()); void reader.cancel().catch(() => undefined) }
    signal.addEventListener('abort', stop, { once: true })
    reader.read().then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/** 帧可以跨网络块和UTF-8字符；只有空行结束的data帧才可交付。 */
function consumeAnswerFrames(state: AnswerStreamState, params: AssistantAnswerParams & { signal: AbortSignal }) {
  let match: RegExpExecArray | null
  while ((match = /\r?\n\r?\n|\r\r/.exec(state.buffer))) {
    if (params.signal.aborted) throw stoppedError()
    const frame = state.buffer.slice(0, match.index)
    state.buffer = state.buffer.slice(match.index + match[0].length)
    const data = frame.split(/\r\n|\r|\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).replace(/^ /, '')).join('\n')
    if (!data) continue
    const event = parseAnswerEvent(data)
    if (event.type === 'error') throw new Error(event.message)
    if (event.type === 'done') { state.done = true; return }
    if (state.content.length + event.delta.length > 8192) throw new Error('助手回答超过长度上限，请拆分问题')
    state.content += event.delta
    if (params.signal.aborted) throw stoppedError()
    if (event.delta) params.onDelta?.(event.delta)
  }
}

function parseAnswerEvent(data: string): { type: 'delta'; delta: string } | { type: 'done' } | { type: 'error'; message: string } {
  let event: { type?: unknown; delta?: unknown; message?: unknown } | null
  try { event = JSON.parse(data) as typeof event } catch { throw new Error('助手流式响应格式无效，请重试') }
  if (event?.type === 'done') return { type: 'done' }
  if (event?.type === 'delta' && typeof event.delta === 'string') return { type: 'delta', delta: event.delta }
  if (event?.type === 'error' && typeof event.message === 'string') return { type: 'error', message: event.message.slice(0, 500) || '回答生成中断，请重试' }
  throw new Error('助手流式响应格式无效，请重试')
}

function createDeadline(external?: AbortSignal) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  external?.addEventListener('abort', stop, { once: true })
  if (external?.aborted) stop()
  const timer = setTimeout(stop, TURN_TIMEOUT_MS)
  return { signal: controller.signal, dispose: () => {
    clearTimeout(timer)
    external?.removeEventListener('abort', stop)
  } }
}

async function readEnvelope(response: Response): Promise<unknown> {
  if (!response.body?.getReader) return response.json().catch(() => null)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > RESPONSE_BYTES) { await reader.cancel(); throw new Error('助手响应过大，请缩小查询范围') }
      chunks.push(next.value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown
}

function parseEnvelope(response: Response, value: unknown): AssistantTurnResponse {
  const envelope = value as { success?: boolean; desc?: unknown; data?: unknown } | null
  if (!response.ok || envelope?.success !== true) {
    throw new Error(typeof envelope?.desc === 'string' ? envelope.desc : `助手请求失败（HTTP ${response.status}）`)
  }
  const data = envelope.data as AssistantTurnResponse | undefined
  if (!data || typeof data.content !== 'string' || data.content.length > 8192 || !Array.isArray(data.toolCalls) || data.toolCalls.length > 4) {
    throw new Error('助手响应格式无效，请重试')
  }
  data.toolCalls.forEach(assertToolCall)
  if (new Set(data.toolCalls.map(call => call.id)).size !== data.toolCalls.length) throw new Error('助手返回了重复查询标识')
  return data
}

function assertToolCall(call: AssistantToolCall) {
  if (!call || typeof call.id !== 'string' || !call.id.trim() || call.id.length > 128 || /[\u0000-\u001f\u007f]/.test(call.id)
    || !ASSISTANT_TOOL_NAMES.includes(call.name) || !call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) {
    throw new Error('助手请求了不支持的查询工具')
  }
}

export function stoppedError() {
  const error = new Error('问答已停止')
  error.name = 'AbortError'
  return error
}

function errorMessage(error: unknown) {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message
  return typeof error === 'string' ? error : '无法连接助手服务，请检查网络后重试'
}
