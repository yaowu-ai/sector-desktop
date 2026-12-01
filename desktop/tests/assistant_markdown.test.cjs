const { afterEach, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const answer = '## 概述\n\n**最近24小时**完成2次普通养号。\n\n## 指标与状态\n\n| 指标 | 数值 |\n| --- | ---: |\n| 已完成 | 2 |\n| 失败 | 0 |\n\n- 检查登录状态\n- 查看执行记录\n\n1. 先处理异常\n2. 再继续观察\n'
const nativeCalls = [], warnings = [], browserCalls = []
let failOpen = false
const window = { __TAURI_INTERNALS__: {}, open: (...args) => browserCalls.push(args) }
afterEach(() => { nativeCalls.length = 0; warnings.length = 0; browserCalls.length = 0; failOpen = false; window.__TAURI_INTERNALS__ = {} })

function load(relative, overrides = {}) {
  const filename = path.resolve(__dirname, '../src', relative), exports = {}
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText
  vm.runInNewContext(code, { exports, URL, window, console, require: id => {
    if (Object.hasOwn(overrides, id)) return overrides[id]
    if (id === './AssistantMarkdown') return renderer()
    if (id === '../../services/assistantPresentation') return load('services/assistantPresentation.ts')
    if (id === './AssistantMessageParts') return { AssistantAnalysisTimeline: () => null, AssistantAvatar: () => null, assistantToolStepLabel: tool => tool }
    if (id === '../../services/api') return { openExternalLink: async url => { nativeCalls.push(url); if (failOpen) throw Error('fixture failure') } }
    return require(id)
  } }, { filename })
  return exports
}
function renderer() {
  return load('components/assistant/AssistantMarkdown.tsx', { antd: { message: { warning: text => warnings.push(text) } } })
}
function render(content) { return renderToStaticMarkup(React.createElement(renderer().AssistantMarkdown, { content })) }

test('actual assistant entry renders model Markdown through the real renderer', () => {
  const state = [{}, '', [{ id: 1, question: '最近一天怎么样？', scope: {}, answer, results: [] }], [], '', false, false]
  const hooks = { ...React, useState: () => [state.shift(), () => {}], useRef: current => ({ current }),
    useEffect() {}, useCallback: callback => callback }
  const { default: Panel } = load('components/assistant/OperatingAssistant.tsx', { react: hooks,
    '../../app/DesktopAuthContext': { useDesktopAuth: () => ({ session: { userRole: 1 } }) },
    '../../services/assistantController': {}, '../../services/assistantNavigation': {},
    '../../services/assistantScope': { formatAssistantScope: () => '全部可用历史' }, './AssistantResult': { AssistantResult: () => null },
    './AssistantDrawerShell': { AssistantDrawerShell: ({ children, footer }) => React.createElement('aside', null, children, footer) },
  })
  const html = renderToStaticMarkup(Panel({ open: true, onClose() {} }))
  assert.match(html, /<h2>概述<\/h2>/)
  assert.match(html, /<strong>最近24小时<\/strong>/)
  assert.match(html, /<table/); assert.doesNotMatch(html, /## 概述|\*\*最近24小时\*\*/)
})

test('real Markdown/GFM parsing renders aligned tables and nested lists', () => {
  const html = render(answer + '\n- 上级\n  - 下级\n\n~~已结束~~')
  assert.match(html, /<thead>/); assert.match(html, /<tbody>/)
  assert.match(html, /style="text-align:right"/)
  assert.match(html, /<ul>/); assert.match(html, /<ol>/); assert.match(html, /下级/); assert.match(html, /<del>已结束<\/del>/)
  assert.match(html, /role="region"/); assert.match(html, /aria-label="回答数据表格"/)
})

test('code, blockquotes and literal source are preserved without executing HTML', () => {
  const html = render('> 注意数据缺口\n\n`run_id`\n\n```html\n<script>alert(1)</script>\n```\n\n---')
  assert.match(html, /<blockquote>/); assert.match(html, /<code>run_id<\/code>/)
  assert.match(html, /<pre>/); assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>/); assert.match(html, /<hr/)
})

test('raw HTML, unsafe URLs and remote images cannot create executable elements or requests', () => {
  const html = render('<script>alert(1)</script>\n\n<iframe src="https://tracking.example"></iframe>\n\n<img src=x onerror=alert(1)>\n\n[危险](javascript:alert%281%29)\n\n[本地](file:///C:/secret.txt)\n\n![远程图片](https://tracking.example/pixel.png)\n\n[正常](https://example.com/docs)')
  assert.doesNotMatch(html, /<script|<iframe|<img|onerror=|href="javascript:|href="file:/)
  assert.match(html, /href="https:\/\/example.com\/docs"/)
  assert.match(html, /rel="noopener noreferrer"/)
  assert.equal(nativeCalls.length, 0); assert.equal(browserCalls.length, 0)
})

test('Markdown links open through the existing native bridge only after a user action', async () => {
  const { AssistantMarkdownLink } = renderer()
  let prevented = 0
  const link = AssistantMarkdownLink({ href: 'https://example.com/docs', children: '说明' })
  assert.equal(nativeCalls.length, 0)
  link.props.onClick({ preventDefault: () => prevented++ })
  await new Promise(setImmediate)
  assert.equal(prevented, 1); assert.deepEqual(nativeCalls, ['https://example.com/docs'])
  failOpen = true
  link.props.onClick({ preventDefault() {} })
  await new Promise(setImmediate)
  assert.equal(warnings.length, 1); failOpen = false
})

test('empty/plain/CRLF replies and GFM tasklists remain readable', () => {
  assert.doesNotThrow(() => render(''))
  assert.match(render('普通文本'), /<p>普通文本<\/p>/)
  assert.match(render('## 标题\r\n\r\n**说明**'), /<h2>标题<\/h2>/)
  const tasks = render('- [x] 已检查\n- [ ] 待处理')
  assert.match(tasks, /disabled=""/); assert.match(tasks, /checked=""/)
})

test('only absolute HTTP links are actionable and auxiliary clicks cannot navigate the desktop', async () => {
  const { AssistantMarkdownLink } = renderer()
  for (const href of ['javascript:alert(1)', 'file:///C:/secret.txt', 'data:text/html,unsafe', 'https://u:p@example.com/', '/inside-app', '#section', 'https://example.com/\nunsafe']) {
    const link = AssistantMarkdownLink({ href, children: '不可执行' })
    assert.equal(link.type, 'span')
  }
  const link = AssistantMarkdownLink({ href: 'https://example.com/docs', children: '说明' })
  link.props.onAuxClick({ type: 'auxclick', button: 2, preventDefault() { throw Error('right click must keep context menu') } })
  assert.equal(nativeCalls.length, 0)
  let prevented = false
  link.props.onAuxClick({ type: 'auxclick', button: 1, preventDefault() { prevented = true } })
  await new Promise(setImmediate)
  assert.equal(prevented, true); assert.deepEqual(nativeCalls, ['https://example.com/docs'])
})

test('browser preview opens safe links in a separate window without changing its current page', () => {
  delete window.__TAURI_INTERNALS__
  const link = renderer().AssistantMarkdownLink({ href: 'https://example.com/docs', children: '说明' })
  let prevented = false
  link.props.onClick({ preventDefault() { prevented = true } })
  assert.equal(prevented, true); assert.equal(nativeCalls.length, 0)
  assert.equal(browserCalls[0][0], 'https://example.com/docs'); assert.equal(browserCalls[0][1], '_blank')
  assert.equal(browserCalls[0][2], 'noopener,noreferrer')
})
