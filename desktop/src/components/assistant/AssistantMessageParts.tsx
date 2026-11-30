import { Check, CircleAlert, LoaderCircle, Sparkles, UserRound, X } from 'lucide-react'
import type { AssistantToolName } from '../../services/assistantTypes'

export type AssistantStepStatus = 'running' | 'completed' | 'failed' | 'stopped'
export interface AssistantStep {
  id: string
  label: string
  status: AssistantStepStatus
  detail?: string
}

const TOOL_LABELS: Record<AssistantToolName, string> = {
  get_warmup_summary: '读取普通养号统计',
  list_warmup_runs: '读取普通养号执行记录',
  get_run_details: '读取执行阶段详情',
  search_execution_logs: '检索相关执行日志',
}

export function assistantToolStepLabel(tool: AssistantToolName) {
  return TOOL_LABELS[tool]
}

export function AssistantAvatar({ kind }: { kind: 'user' | 'assistant' }) {
  return <span className={`assistant-avatar assistant-avatar-${kind}`} aria-label={kind === 'user' ? '你' : '运营助手'}>
    {kind === 'user' ? <UserRound size={16} /> : <Sparkles size={16} />}
  </span>
}

export function AssistantAnalysisTimeline({ steps, running }: { steps: AssistantStep[]; running: boolean }) {
  if (!steps.length) return null
  const title = running ? '正在分析…' : '分析完成'
  return <details className="assistant-analysis" open={running}>
    <summary><span className={`assistant-analysis-dot${running ? ' is-running' : ''}`} />{title}<span className="assistant-analysis-count">{steps.length} 个步骤</span></summary>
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
  if (status === 'failed') return <CircleAlert size={14} />
  return <X size={14} />
}
