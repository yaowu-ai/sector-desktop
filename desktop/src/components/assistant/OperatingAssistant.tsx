import { Alert, Button, Input, Tag } from 'antd'
import { Send, Square } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useDesktopAuth } from '../../app/DesktopAuthContext'
import { askAssistant, createDefaultAssistantScope } from '../../services/assistantController'
import { openAssistantEvidence } from '../../services/assistantNavigation'
import { formatAssistantScope } from '../../services/assistantScope'
import type { AssistantEvidence, AssistantMessage, AssistantScope } from '../../services/assistantTypes'
import { appendAssistantDelta, beginAssistantTool, completeAssistantTool, createAssistantEntry, finishAssistantEntry, startAssistantAnswer } from '../../services/assistantPresentation'
import type { AssistantEntryState } from '../../services/assistantPresentation'
import { AssistantResult } from './AssistantResult'
import { AssistantDrawerShell } from './AssistantDrawerShell'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantAnalysisTimeline, AssistantAvatar } from './AssistantMessageParts'
import type { AssistantSeed } from './AssistantLauncher'

type Entry = AssistantEntryState
const PROMPTS = ['普通养号任务的整体执行情况怎么样？', '哪些账号的普通养号需要关注？', '最近一天的普通养号任务怎么样？']

export default function OperatingAssistant({ open, seed, onClose }: { open: boolean; seed?: AssistantSeed; onClose: () => void }) {
  const auth = useDesktopAuth()
  const [scope, setScope] = useState(createDefaultAssistantScope)
  const [question, setQuestion] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [history, setHistory] = useState<AssistantMessage[]>([])
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const active = useRef<AbortController | null>(null)
  const sequence = useRef(0)
  const bottom = useRef<HTMLDivElement>(null)
  const chat = useRef<HTMLDivElement>(null)
  const followOutput = useRef(true)
  useEffect(() => { if (seed) { setScope(seed.scope); setQuestion(seed.question) } }, [seed])
  useEffect(() => { if (!open) active.current?.abort(); return () => { active.current?.abort() } }, [open])
  useEffect(() => { if (followOutput.current) bottom.current?.scrollIntoView({ block: 'nearest' }) }, [entries, progress])
  const send = useCallback(async (text = question, requestedScope = scope, retryId?: number) => {
    if (busy || active.current || !text.trim() || !auth.session || auth.session.userRole !== 1) return
    const controller = new AbortController(); active.current = controller
    const id = retryId ?? ++sequence.current
    const update = (value: Partial<Entry>) => setEntries(current => current.map(entry => entry.id === id ? { ...entry, ...value } : entry))
    const updateStep = (step: (entry: Entry) => Entry) => setEntries(current => current.map(entry => entry.id === id ? step(entry) : entry))
    const entry = createAssistantEntry(id, text.trim(), requestedScope)
    followOutput.current = true
    setEntries(current => retryId === undefined ? [...current, entry] : current.map(value => value.id === retryId ? entry : value))
    setQuestion(''); setBusy(true); setProgress('正在理解问题…')
    try {
      const response = await askAssistant({ session: auth.session, apiBaseUrl: auth.apiBaseUrl, question: text.trim(), scope: requestedScope,
        history, signal: controller.signal, onProgress: progressText => { if (!controller.signal.aborted) setProgress(progressText) },
        onToolStart: call => { if (!controller.signal.aborted) updateStep(entry => beginAssistantTool(entry, call)) }, onToolResult: result => {
          if (controller.signal.aborted) return
          updateStep(entry => completeAssistantTool(entry, result))
        }, onAnswerStart: () => {
          if (!controller.signal.aborted) { updateStep(startAssistantAnswer); setProgress('正在生成回答…') }
        }, onAnswerDelta: delta => { if (!controller.signal.aborted) updateStep(entry => appendAssistantDelta(entry, delta)) } })
      if (!controller.signal.aborted) { update({ answer: response.answer, results: response.results }); updateStep(entry => finishAssistantEntry(entry, 'completed')); setHistory(response.history) }
    } catch (error) {
      const stopped = controller.signal.aborted
      updateStep(entry => finishAssistantEntry(entry, stopped ? 'stopped' : 'failed', stopped ? '本次问答已停止，已返回内容尚未完整。' : error instanceof Error ? error.message : String(error)))
    }
    finally { if (active.current === controller) { active.current = null; setBusy(false); setProgress('') } }
  }, [auth.session, auth.apiBaseUrl, busy, question, scope, history])
  const composer = <footer className="assistant-composer"><Input.TextArea aria-label="向运营助手提问" value={question} onChange={event => setQuestion(event.target.value)}
    placeholder="询问执行情况，或继续追问…" maxLength={2000} autoSize={{ minRows: 2, maxRows: 5 }}
    onPressEnter={event => { if (!event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
    <div className="assistant-composer-actions"><span>Enter 发送 · Shift+Enter 换行</span>{busy ? <Button icon={<Square size={14} />} onClick={() => active.current?.abort()}>停止回答</Button>
      : <Button type="primary" icon={<Send size={16} />} disabled={!question.trim()} onClick={() => void send()}>发送</Button>}</div>
  </footer>
  return <AssistantDrawerShell open={open} onClose={onClose} expanded={expanded} onExpandedChange={() => setExpanded(!expanded)} footer={composer}>
    <AssistantDataScope scope={scope} onClear={() => setScope(createDefaultAssistantScope())} disabled={busy} />
    <div className="assistant-chat" ref={chat} aria-live="polite" onScroll={() => {
      const node = chat.current
      if (node) followOutput.current = node.scrollHeight - node.scrollTop - node.clientHeight < 72
    }}>
      {!entries.length && <div className="assistant-welcome"><h3>从执行记录中找到答案</h3><p>查询执行记录与 Session 日志的执行情况、异常和明细。回答会附上查询范围和可追溯的依据。</p>
        {PROMPTS.map(text => <button type="button" key={text} onClick={() => void send(text)}>{text}<span>↗</span></button>)}</div>}
      {entries.map(entry => <AssistantEntry key={entry.id} entry={entry} onFollowUp={text => void send(text, entry.scope)} onRetry={() => void send(entry.question, entry.scope, entry.id)} disabled={busy} />)}
      {busy && <div className="assistant-progress" role="status"><span className="assistant-progress-dot" />{progress}</div>}
      <div ref={bottom} />
    </div>
  </AssistantDrawerShell>
}

export function AssistantDataScope({ scope, onClear, disabled }: { scope: AssistantScope; onClear: () => void; disabled: boolean }) {
  const contextual = Boolean(scope.startTs || scope.endTs || scope.accountId)
  return <section className="assistant-scope" aria-label="数据范围"><div className="assistant-scope-label">
    <strong>{contextual ? '已带入当前页面条件' : '全部可用历史'}</strong><Tag>TikTok · 执行记录与日志</Tag></div>
    {contextual && <div className="assistant-scope-context"><span className="assistant-meta">{formatAssistantScope(scope)}</span>
      <Button size="small" disabled={disabled} onClick={onClear}>查询全部数据</Button></div>}
    <span className="assistant-meta">可直接在问题中指定时间、账号或执行状态。</span>
  </section>
}

export function AssistantEntry({ entry, onFollowUp, onRetry, disabled }: { entry: Entry; onFollowUp: (text: string) => void; onRetry?: () => void; disabled: boolean }) {
  const scopes = [...new Set(entry.results.map(result => formatAssistantScope(result.scope)))]
  const hasPeriod = entry.results.some(result => result.scope.startTs && result.scope.endTs)
  return <article className="assistant-entry"><div className="assistant-user-message"><div className="assistant-message-column">
    <div className="assistant-message-label">你</div><div className="assistant-question">{entry.question}</div>
    <p className="assistant-meta">{scopes.length ? `本次依据范围：${scopes.join('；')}` : `数据范围：${formatAssistantScope(entry.scope)}`}</p>
  </div><AssistantAvatar kind="user" /></div>
    <div className="assistant-agent-message"><AssistantAvatar kind="assistant" /><div className="assistant-message-column"><div className="assistant-message-label">运营助手</div>
      <AssistantAnalysisTimeline steps={entry.steps ?? []} running={entry.phase === 'analyzing'} phase={entry.phase} elapsedMs={entry.endedAt && entry.startedAt ? entry.endedAt - entry.startedAt : undefined} />
      {entry.answer && <AssistantMarkdown content={entry.answer} />}
      {entry.phase === 'answering' && <span className="assistant-writing" role="status">正在输出回答…</span>}
      {entry.error && <Alert type="warning" showIcon message={entry.error} action={<Button size="small" disabled={disabled} onClick={onRetry ?? (() => onFollowUp(entry.question))}>重试</Button>} />}
      {entry.phase !== 'analyzing' && entry.phase !== 'answering' && <AssistantResult results={entry.results} onEvidence={viewEvidence} />}
      {entry.answer && (!entry.phase || entry.phase === 'completed') && <div className="assistant-followups"><Button size="small" disabled={disabled} onClick={() => onFollowUp('请进一步说明上面异常或失败的原因，并附上证据。')}>继续分析异常</Button>
        {hasPeriod && <Button size="small" disabled={disabled} onClick={() => onFollowUp('请将上面的时间范围与前一个等长时间范围比较，并说明数据缺口。')}>与前一时段比较</Button>}</div>}
    </div></div>
  </article>
}

function viewEvidence(evidence: AssistantEvidence) { openAssistantEvidence(evidence) }
