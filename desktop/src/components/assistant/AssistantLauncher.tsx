import { Alert, Button } from 'antd'
import { Sparkles } from 'lucide-react'
import { Component, lazy, Suspense, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useDesktopAuth } from '../../app/DesktopAuthContext'
import { ASSISTANT_OPEN_EVENT, clearAssistantNavigation } from '../../services/assistantNavigation'
import type { AssistantScope } from '../../services/assistantTypes'
import { AssistantDrawerShell } from './AssistantDrawerShell'
import './assistant.css'

const OperatingAssistant = lazy(() => import('./OperatingAssistant'))
export interface AssistantSeed { scope: AssistantScope; question: string }

class AssistantBoundary extends Component<{ children: ReactNode; onClose: () => void; open: boolean }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidUpdate(previous: Readonly<{ open: boolean }>) {
    if (this.state.failed && !previous.open && this.props.open) this.setState({ failed: false })
  }
  render() {
    if (!this.state.failed) return this.props.children
    if (!this.props.open) return null
    return <AssistantDrawerShell open={this.props.open} onClose={this.props.onClose}><div className="assistant-fallback">
      <Alert type="error" message="助手暂时无法加载" description="可以关闭后重试，其他页面仍可继续使用。" /></div></AssistantDrawerShell>
  }
}

export function AssistantLauncher({ platform }: { platform: string }) {
  const auth = useDesktopAuth()
  const [open, setOpen] = useState(false)
  const [visited, setVisited] = useState(false)
  const [seed, setSeed] = useState<AssistantSeed>()
  const allowed = auth.session?.userRole === 1 && platform === 'tiktok'
  useEffect(() => () => clearAssistantNavigation(), [auth.session?.userId])
  useEffect(() => {
    if (!allowed) { setOpen(false); setVisited(false); setSeed(undefined); clearAssistantNavigation(); return }
    const receive = (event: Event) => { setSeed((event as CustomEvent<AssistantSeed>).detail); setVisited(true); setOpen(true) }
    window.addEventListener(ASSISTANT_OPEN_EVENT, receive)
    return () => window.removeEventListener(ASSISTANT_OPEN_EVENT, receive)
  }, [allowed, auth.session?.userId])
  if (!allowed) return null
  return <><Button icon={<Sparkles size={16} />} onClick={() => { setVisited(true); setOpen(true) }}>运营助手</Button>
    {visited && <AssistantBoundary key={auth.session?.userId} open={open} onClose={() => setOpen(false)}>
      <Suspense fallback={<AssistantDrawerShell open={open} onClose={() => setOpen(false)}><p className="assistant-fallback" role="status">正在加载运营助手…</p></AssistantDrawerShell>}>
        <OperatingAssistant open={open} seed={seed} onClose={() => setOpen(false)} />
      </Suspense>
    </AssistantBoundary>}
  </>
}
