import { Alert, Button, Card, Tooltip } from 'antd'
import dayjs from 'dayjs'
import type { Dayjs } from 'dayjs'
import { Sparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'

import { useDesktopAuth } from '../../app/DesktopAuthContext'
import { usePlatformContext } from '../../app/PlatformContext'
import { ASSISTANT_OPEN_EVENT, ASSISTANT_NAVIGATE_EVENT, consumeAssistantNavigation } from '../../services/assistantNavigation'
import type { AssistantNavigation } from '../../services/assistantNavigation'
import type { AssistantEvidence } from '../../services/assistantTypes'

interface AnalyzeProps { accountId?: string; timeRange?: [Dayjs, Dayjs] | null; scope?: string; days?: number }
export function resolveAssistantPageScope(props: AnalyzeProps, end = dayjs()) {
  const account = props.accountId ? { accountId: props.accountId } : {}
  const range = (props.scope === undefined || props.scope === 'custom') && props.timeRange ? props.timeRange
    : props.scope === 'today' ? [end.startOf('day'), end]
      : props.scope === 'recent_days' ? [end.subtract(props.days ?? 7, 'day'), end] : undefined
  if (!range) return { invalid: false, scope: account }
  const span = range[1].valueOf() - range[0].valueOf()
  return { invalid: !Number.isFinite(span) || span <= 0, scope: {
    startTs: range[0].format('YYYY-MM-DDTHH:mm:ss.SSS'), endTs: range[1].format('YYYY-MM-DDTHH:mm:ss.SSS'), ...account,
  } }
}

export function AssistantAnalyzeButton(props: AnalyzeProps) {
  const auth = useDesktopAuth()
  const { currentPlatform } = usePlatformContext()
  if (auth.session?.userRole !== 1 || currentPlatform !== 'tiktok') return null
  const { invalid } = resolveAssistantPageScope(props)
  const open = () => {
    const selected = resolveAssistantPageScope(props)
    if (selected.invalid) return
    window.dispatchEvent(new CustomEvent(ASSISTANT_OPEN_EVENT, { detail: {
      scope: selected.scope,
      question: '请分析当前时间和账号范围内的执行记录与 Session 日志，说明执行情况和需要关注的问题。',
    } }))
  }
  return <Tooltip title={invalid ? '请检查页面时间条件，结束时间应晚于开始时间' : '带入页面当前条件；未指定时间时查询全部可用历史'}>
    <Button disabled={invalid} icon={<Sparkles size={16} />} onClick={open}>分析当前结果</Button>
  </Tooltip>
}

export function useAssistantEvidenceNavigation(page: 'records' | 'sessions', onNavigate: (value: AssistantNavigation) => void) {
  const current = useRef(onNavigate)
  current.current = onNavigate
  useEffect(() => {
    const receive = (event: Event) => {
      const target = (event as CustomEvent<AssistantNavigation>).detail
      if (target?.page === page) { consumeAssistantNavigation(page); current.current(target) }
    }
    const target = consumeAssistantNavigation(page)
    if (target) current.current(target)
    window.addEventListener(ASSISTANT_NAVIGATE_EVENT, receive)
    return () => window.removeEventListener(ASSISTANT_NAVIGATE_EVENT, receive)
  }, [page])
}

export function AssistantEvidenceNotice({ evidence, onClose }: { evidence: AssistantEvidence | null; onClose: () => void }) {
  const [result, setResult] = useState<{ content: string; available: boolean; warning?: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!evidence) return
    let active = true
    setError(''); setResult(undefined)
    invoke<{ content: string; available: boolean; warning?: string }>('get_assistant_evidence', { evidence })
      .then(value => { if (active) setResult(value) }).catch(value => { if (active) setError(String(value)) })
    return () => { active = false }
  }, [evidence])
  if (!evidence) return null
  return <Card className="assistant-evidence-notice" size="small" title={`助手证据 · ${evidence.label}`}
    extra={<Button type="text" onClick={onClose}>收起证据</Button>}>
    {error ? <Alert type="warning" message="暂时无法读取证据" description={error} /> : !result ? <p role="status">正在定位原始证据…</p> : <>
      {result.warning && <Alert type="warning" message={result.warning} />}
      {result.available ? <pre className="assistant-evidence-content">{result.content}</pre> : <p>原始证据已轮转或清理，无法再次读取。</p>}
    </>}
  </Card>
}
