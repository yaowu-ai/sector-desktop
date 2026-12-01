import { Check, CircleAlert, LoaderCircle, Sparkles, UserRound, X } from 'lucide-react'
import type { AssistantToolName } from '../../services/assistantTypes'
import type { AssistantStep, AssistantStepStatus, AssistantPhase } from '../../services/assistantPresentation'
export type { AssistantStep, AssistantStepStatus } from '../../services/assistantPresentation'

const TOOL_LABELS: Record<AssistantToolName, string> = {
  get_warmup_summary: '读取普通养号统计',
  list_warmup_runs: '读取普通养号执行记录',
  get_run_details: '读取执行阶段详情',
  list_execution_records: '读取执行记录明细', summarize_execution_records: '统计完整查询范围',
  get_execution_record: '读取单条执行详情', get_execution_log_details: '读取单条日志详情', search_execution_logs: '检索相关执行日志',
}

export function assistantToolStepLabel(tool: AssistantToolName) {
  return TOOL_LABELS[tool]
}

export function AssistantAvatar({ kind }: { kind: 'user' | 'assistant' }) {
  return <span className={`assistant-avatar assistant-avatar-${kind}`} aria-label={kind === 'user' ? '你' : '运营助手'}>
    {kind === 'user' ? <UserRound size={16} /> : <Sparkles size={16} />}
  </span>
}

export function AssistantAnalysisTimeline({ steps, running, phase, elapsedMs }: { steps: AssistantStep[]; running: boolean; phase?: AssistantPhase; elapsedMs?: number }) {
  if (!steps.length) return null
  const interrupted = phase === 'failed' && !steps.every(step => step.status === 'completed' || step.status === 'warning')
  const stopped = phase === 'stopped' && steps.some(step => step.status === 'stopped')
  const title = running ? '正在分析…' : interrupted ? '分析失败' : stopped ? '分析已停止' : '分析完成'
  return <details key={running ? 'running' : 'settled'} className="assistant-analysis" open={running}>
    <summary><span className={`assistant-analysis-dot${running ? ' is-running' : ''}`} />{title}<span className="assistant-analysis-count">{steps.length} 个步骤{elapsedMs !== undefined ? ` · ${Math.max(1, Math.round(elapsedMs / 1000))}秒` : ''}</span></summary>
    <div className="assistant-analysis-list">
      {steps.map(step => <div className="assistant-analysis-step" key={step.id}>
        <span className={`assistant-analysis-status is-${step.status}`} aria-hidden="true"><StepIcon status={step.status} /></span>
        <div className="assistant-analysis-copy"><strong>{step.label}</strong>{step.detail && <span>{step.detail}</span>}</div>
      </div>)}
    </div>
  </details>
}

function StepIcon({ status }: { status: AssistantStepStatus }) {
  if (status === 'running') return <LoaderCircle className="assistant-step-spinner" size={14} />
  if (status === 'completed') return <Check size={14} />
  if (status === 'warning') return <CircleAlert size={14} />
  if (status === 'failed') return <CircleAlert size={14} />
  return <X size={14} />
}
