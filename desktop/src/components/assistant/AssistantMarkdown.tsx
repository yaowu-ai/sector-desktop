import { message } from 'antd'
import { memo } from 'react'
import type { ComponentProps, MouseEvent, ReactNode } from 'react'
import Markdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { openExternalLink } from '../../services/api'

const components: Components = {
  a: AssistantMarkdownLink,
  table: AssistantMarkdownTable,
  // Model responses must not load remote images or tracking pixels automatically.
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
}

/** Parse responses as React nodes; raw HTML stays disabled and old replies are memoized. */
export const AssistantMarkdown = memo(function AssistantMarkdown({ content }: { content: string }) {
  return <div className="assistant-answer"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
    {content}
  </Markdown></div>
})

export function AssistantMarkdownLink({ href, children }: ComponentProps<'a'>) {
  const url = safeHttpUrl(href)
  if (!url) return <span>{children}</span>
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.type === 'auxclick' && event.button !== 1) return
    event.preventDefault()
    if ('__TAURI_INTERNALS__' in window) {
      void openExternalLink(url).catch(() => { message.warning('链接暂时无法打开') })
    } else {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
  return <a href={url} target="_blank" rel="noopener noreferrer" onClick={open} onAuxClick={open}>{children}</a>
}

function AssistantMarkdownTable({ children }: { children?: ReactNode }) {
  return <div className="assistant-markdown-table" role="region" aria-label="回答数据表格" tabIndex={0}>
    <table>{children}</table>
  </div>
}

function safeHttpUrl(value?: string) {
  if (!value || /[\u0000-\u001f\u007f]/.test(value)) return undefined
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined
  } catch { return undefined }
}
