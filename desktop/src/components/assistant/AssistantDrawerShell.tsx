import { Button, Drawer, Space } from 'antd'
import { Maximize2, Minimize2, X } from 'lucide-react'
import type { ReactNode } from 'react'

interface DrawerShellProps {
  open: boolean
  onClose: () => void
  expanded?: boolean
  onExpandedChange?: () => void
  footer?: ReactNode
  children: ReactNode
}

/** Portal keeps the drawer outside the header's filtered containing block. */
export function AssistantDrawerShell({ open, onClose, expanded, onExpandedChange, footer, children }: DrawerShellProps) {
  return <Drawer rootClassName="operating-assistant-drawer" placement="right" open={open} onClose={onClose}
    getContainer={() => document.body} width={expanded ? 'min(920px, calc(100vw - 32px))' : 'min(520px, 100vw)'}
    mask={false} push={false} closable={false} destroyOnHidden={false}
    title={<div className="assistant-heading"><strong>运营助手</strong><span className="assistant-meta">执行记录与日志 · 查询与分析</span></div>}
    extra={<Space size={4}>
      {onExpandedChange && <Button type="text" aria-label={expanded ? '收起展开' : '展开助手'}
        icon={expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />} onClick={onExpandedChange} />}
      <Button type="text" aria-label="关闭运营助手" icon={<X size={18} />} onClick={onClose} />
    </Space>}
    styles={{ header: { padding: '16px 20px' }, body: { display: 'flex', flexDirection: 'column', padding: 0, minHeight: 0, overflow: 'hidden' },
      footer: { padding: 0, borderTop: 'none' } }} footer={footer}>
    {children}
  </Drawer>
}
