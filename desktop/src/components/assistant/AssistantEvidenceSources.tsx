import { Modal, Pagination } from 'antd'
import { ChevronDown, ChevronRight, FileText } from 'lucide-react'
import { useState } from 'react'
import type { AssistantEvidence, AssistantToolResult } from '../../services/assistantTypes'

interface SourcesProps { results: AssistantToolResult[]; onEvidence: (evidence: AssistantEvidence) => void }
interface Source { evidence: AssistantEvidence; snippet?: string }
const PAGE_SIZE = 10

/** Keep the complete returned reference set without mounting a long inline list. */
export function AssistantEvidenceSources({ results, onEvidence }: SourcesProps) {
  const [expanded, setExpanded] = useState(false)
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(1)
  const sources = collectSources(results)
  if (!sources.length) return null
  const select = (evidence: AssistantEvidence) => { setOpen(false); onEvidence(evidence) }
  const current = Math.min(page, Math.ceil(sources.length / PAGE_SIZE))
  return <section className="assistant-sources" aria-label="查询证据">
    <button type="button" className="assistant-sources-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}查看依据<span>共 {sources.length} 条</span>
    </button>
    {expanded && <div className="assistant-sources-expanded">
      <div className="assistant-evidence-preview">{sources.slice(0, 5).map(source => <EvidenceSourceRow key={source.evidence.id} {...source} onEvidence={select} />)}</div>
      <button type="button" className="assistant-sources-all" onClick={() => { setPage(1); setOpen(true) }}>查看全部 {sources.length} 条依据</button>
    </div>}
    <Modal title="全部查询依据" open={open} onCancel={() => setOpen(false)} footer={null} width={680} className="assistant-evidence-modal">
      <p className="assistant-meta">以下为本次分析已返回的依据，点击可定位原始记录。数据覆盖提示仍以回答中的说明为准。</p>
      <div className="assistant-evidence-page">{sources.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE).map(source => <EvidenceSourceRow key={source.evidence.id} {...source} onEvidence={select} />)}</div>
      <Pagination current={current} pageSize={PAGE_SIZE} total={sources.length} showSizeChanger={false} onChange={setPage} size="small" />
    </Modal>
  </section>
}

export function EvidenceSourceRow({ evidence, snippet, onEvidence }: Source & Pick<SourcesProps, 'onEvidence'>) {
  const category = evidence.kind === 'log' ? '执行日志' : evidence.kind === 'run' ? '运行阶段'
    : ({ videos: '视频明细', target_engagements: '目标互动', target_follows: '目标关注' } as Record<string, string>)[evidence.dataset ?? 'actions'] ?? '动作记录'
  return <button type="button" className="assistant-source-row" onClick={() => onEvidence(evidence)}>
    <FileText size={15} aria-hidden="true" /><span><strong>{evidence.label}</strong>
      <span className="assistant-source-meta">{evidence.accountId ? `账号：${evidence.accountId}` : '账号未标注'} · {category}</span>
      {snippet && <span className="assistant-source-snippet">{snippet}</span>}
    </span><ChevronRight size={14} aria-hidden="true" />
  </button>
}

function collectSources(results: AssistantToolResult[]) {
  const sources = new Map<string, Source>()
  for (const result of results) {
    const logs = Array.isArray(result.data.logs) ? result.data.logs : []
    for (const evidence of result.evidence ?? []) {
      const log = logs.find(row => row && typeof row === 'object' && (row as Record<string, unknown>).id === evidence.id) as Record<string, unknown> | undefined
      const snippet = typeof log?.content === 'string' ? log.content.slice(0, 180) : undefined
      sources.set(evidence.id, { evidence, snippet })
    }
  }
  return [...sources.values()]
}
