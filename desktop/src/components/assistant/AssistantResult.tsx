import type { AssistantEvidence, AssistantToolResult } from '../../services/assistantTypes'
import { formatAssistantScope } from '../../services/assistantScope'

interface ResultProps { results: AssistantToolResult[]; onEvidence: (evidence: AssistantEvidence) => void }
interface Summary extends Record<string, unknown> {
  accounts: number
  runs: { total: number; completed: number; failed: number; skipped: number; unfinished: number }
  actions: { videos: number; likes: number; follows: number; comments: number }
}

function isSummary(data: Record<string, unknown>): data is Summary {
  if (!data.runs || !data.actions || typeof data.accounts !== 'number') return false
  const runs = data.runs as Record<string, unknown>, actions = data.actions as Record<string, unknown>
  return ['total', 'completed', 'failed', 'skipped', 'unfinished'].every(key => typeof runs[key] === 'number' && Number(runs[key]) >= 0)
    && ['videos', 'likes', 'follows', 'comments'].every(key => typeof actions[key] === 'number' && Number(actions[key]) >= 0)
}

export function EvidenceButton({ evidence, onEvidence }: { evidence: AssistantEvidence; onEvidence: ResultProps['onEvidence'] }) {
  return <button type="button" className="assistant-evidence-link" onClick={() => onEvidence(evidence)}>{evidence.label}</button>
}

function SummaryMetrics({ data }: { data: Summary }) {
  const items = [['留证运行次数', data.runs?.total], ['普通养号已完成', data.runs?.completed], ['执行失败', data.runs?.failed], ['已跳过', data.runs?.skipped],
    ['未有结束证据', data.runs?.unfinished], ['涉及账号', data.accounts],
    ['浏览视频', data.actions?.videos], ['点赞', data.actions?.likes], ['关注', data.actions?.follows], ['评论', data.actions?.comments]]
  return <dl className="assistant-metrics">{items.map(([label, value]) => <div key={label}>
    <dt>{label}</dt><dd>{typeof value === 'number' ? value.toLocaleString('zh-CN') : '—'}</dd>
  </div>)}</dl>
}

export function AssistantResult({ results, onEvidence }: ResultProps) {
  if (!results.length) return null
  const summaries = results.filter(result => result.tool === 'get_warmup_summary')
  const warnings = [...new Set(results.flatMap(result => result.coverage?.warnings ?? []))]
  const evidence = [...new Map(results.flatMap(result => result.evidence ?? []).map(item => [item.id, item])).values()]
  return <div className="assistant-result">
    {summaries.map((result, index) => <section key={index} className="assistant-result-section" aria-label="记录统计">
      <p className="assistant-meta">{formatAssistantScope(result.scope)}</p>
      <p className="assistant-meta">运行次数按开始时间统计已留证的运行；动作数按动作记录时间统计，包含可用的历史汇总。</p>
      {isSummary(result.data) ? <SummaryMetrics data={result.data} /> : <p role="alert">统计结果不完整，暂时无法展示指标。</p>}
    </section>)}
    {(results.some(result => result.coverage?.truncated) || warnings.length > 0) && <div className="assistant-coverage" role="note">
      <strong>{results.some(result => result.coverage?.truncated) ? '证据不完整' : '数据口径与覆盖'}</strong>
      {warnings.map(warning => <p key={warning}>{warning}</p>)}
    </div>}
    {evidence.length > 0 && <section className="assistant-sources" aria-label="查询证据"><strong>查看依据</strong>
      {evidence.map(item => <EvidenceButton key={item.id} evidence={item} onEvidence={onEvidence} />)}
    </section>}
  </div>
}
