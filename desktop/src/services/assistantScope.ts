import type { AssistantScope } from './assistantTypes'

/** Describe the query actually used, rather than imposing a global time window. */
export function formatAssistantScope(scope: AssistantScope) {
  const time = scope.startTs && scope.endTs
    ? `${scope.startTs.replace('T', ' ')} 至 ${scope.endTs.replace('T', ' ')}`
    : scope.startTs || scope.endTs ? '时间范围不完整' : '全部可用历史'
  return `${time} · ${scope.accountId ?? '全部账号'}`
}
