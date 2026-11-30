import { getDeviceFingerprint } from './desktopApi'
import { ASSISTANT_TOOL_NAMES } from './assistantTypes'
import type { AssistantTurnParams, AssistantTurnResponse, AssistantToolCall } from './assistantTypes'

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

/** 客户端提前阻止无权入口；服务端仍重新读取当前角色与授权。 */
function assertTechnician(params: AssistantTurnParams) {
  if (params.signal?.aborted) throw stoppedError()
  if (params.session.userRole !== 1 || !params.session.accessToken) throw new Error('运营助手仅向技术人员开放')
}

function buildRequest(params: AssistantTurnParams) {
  const base = new URL(params.apiBaseUrl.trim())
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error('助手服务地址无效')
  }
  const body = JSON.stringify({ deviceFingerprint: getDeviceFingerprint(), context: params.context, messages: params.messages })
  if (new TextEncoder().encode(body).length > RESPONSE_BYTES) throw new Error('对话内容过大，请开始新对话或缩小查询范围')
  return { url: `${base.toString().replace(/\/+$/, '')}/assistant/turn`, options: {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json',
      Authorization: `Bearer ${params.session.accessToken}` }, body,
  } }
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
