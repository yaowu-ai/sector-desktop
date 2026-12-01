import type { DesktopSession } from './desktopApi'

export const ASSISTANT_TOOL_NAMES = [
  'get_warmup_summary', 'list_warmup_runs', 'get_run_details', 'search_execution_logs',
  'list_execution_records', 'summarize_execution_records', 'get_execution_record', 'get_execution_log_details',
] as const

export type AssistantToolName = (typeof ASSISTANT_TOOL_NAMES)[number]

export interface AssistantScope {
  startTs?: string
  endTs?: string
  accountId?: string
}

export interface AssistantToolCall {
  id: string
  name: AssistantToolName
  arguments: Record<string, unknown>
}

export type AssistantMessage =
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: AssistantToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string }

export interface AssistantContext {
  evidenceVersion?: 2
  now: string
  timezoneOffsetMinutes: number
  scope?: AssistantScope
}

export interface AssistantTurnResponse {
  content: string
  toolCalls: AssistantToolCall[]
}

export interface AssistantEvidence extends AssistantScope {
  id: string
  kind: 'record' | 'log' | 'run' | 'execution'
  label: string
  runId?: string
  file?: string
  offset?: number
  generation?: string
  dataset?: string
  recordId?: number | string
}

export interface AssistantSummaryData {
  runs: { total: number; completed: number; failed: number; skipped: number; unfinished: number }
  actions: { videos: number; likes: number; follows: number; comments: number }
  accounts: number
}

export interface AssistantToolResult {
  tool: AssistantToolName
  scope: AssistantScope
  generatedAt: string
  data: Record<string, unknown>
  evidence: AssistantEvidence[]
  coverage: { truncated: boolean; warnings: string[] }
}

export interface AssistantTurnParams {
  session: DesktopSession
  apiBaseUrl: string
  context: AssistantContext
  messages: AssistantMessage[]
  signal?: AbortSignal
  analysisOnly?: boolean
}

export interface AssistantAnswerParams extends AssistantTurnParams {
  onDelta?: (delta: string) => void
}

export interface AskAssistantParams {
  session: DesktopSession
  apiBaseUrl: string
  question: string
  scope: AssistantScope
  history?: AssistantMessage[]
  signal?: AbortSignal
  onProgress?: (text: string) => void
  onToolResult?: (result: AssistantToolResult) => void
  onToolStart?: (call: AssistantToolCall) => void
  onAnswerStart?: () => void
  onAnswerDelta?: (delta: string) => void
}

export interface AssistantAnswer {
  answer: string
  history: AssistantMessage[]
  results: AssistantToolResult[]
}
