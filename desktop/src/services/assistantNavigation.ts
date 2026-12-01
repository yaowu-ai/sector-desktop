import type { AssistantEvidence } from './assistantTypes'

export const ASSISTANT_OPEN_EVENT = 'sector:assistant-open'
export const ASSISTANT_NAVIGATE_EVENT = 'sector:assistant-evidence'
export interface AssistantNavigation { page: 'records' | 'sessions'; evidence: AssistantEvidence }
const pending = new Map<string, AssistantNavigation>()

export function openAssistantEvidence(evidence: AssistantEvidence) {
  if (!evidence.id || !['log', 'record', 'run', 'execution'].includes(evidence.kind)) throw new Error('无效证据')
  if (evidence.file && !/^sessions(?:\.[\d-]+)?\.log$/.test(evidence.file)) throw new Error('无效日志来源')
  const page = evidence.kind === 'log' ? 'sessions' : 'records'
  const target: AssistantNavigation = { page, evidence }
  pending.set(page, target)
  window.location.hash = page
  window.dispatchEvent(new CustomEvent(ASSISTANT_NAVIGATE_EVENT, { detail: target }))
}

export function consumeAssistantNavigation(page: string) {
  const target = pending.get(page)
  pending.delete(page)
  return target
}

export function clearAssistantNavigation() { pending.clear() }
