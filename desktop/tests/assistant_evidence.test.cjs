const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const ts = require('typescript'), React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const refs = Array.from({ length: 37 }, (_, i) => ({ id: `log:g:${i}`, kind: 'log', label: `2026-11-30 10:00:${String(i).padStart(2, '0')} 执行日志`,
  accountId: `account-${i}`, offset: i, generation: 'g', file: 'sessions.log' }))
const fixture = { tool: 'search_execution_logs', scope: {}, generatedAt: '', data: { logs: refs.map((ref, i) => ({ id: ref.id, content: `日志摘要${i}` })) },
  evidence: refs, coverage: { truncated: true, warnings: ['日志匹配结果超过返回条数'] } }
function load(relative, hooks = React, overrides = {}) {
  const exports = {}, filename = path.resolve(__dirname, '../src', relative)
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, { exports, require: id => {
      if (overrides[id]) return overrides[id]
      if (id === 'react') return hooks
      if (id === '../../services/assistantScope') return { formatAssistantScope: () => '全部可用历史' }
      if (id === './AssistantEvidenceSources') return load('components/assistant/AssistantEvidenceSources.tsx', hooks)
      return require(id)
    } }, { filename })
  return exports
}
function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  for (const child of React.Children.toArray(node.props?.children)) { const value = find(child, predicate); if (value) return value }
}
function harness(state) {
  let cursor = 0
  const hooks = { ...React, useState(initial) { const i = cursor++; if (!(i in state)) state[i] = initial;
    return [state[i], next => { state[i] = typeof next === 'function' ? next(state[i]) : next }] } }
  const module = load('components/assistant/AssistantEvidenceSources.tsx', hooks)
  return { module, render: props => { cursor = 0; return module.AssistantEvidenceSources(props) } }
}

test('answer keeps coverage visible and sources collapsed instead of rendering dozens of links', () => {
  const { AssistantResult } = load('components/assistant/AssistantResult.tsx')
  const html = renderToStaticMarkup(React.createElement(AssistantResult, { results: [fixture], onEvidence() {} }))
  assert.match(html, /证据不完整/); assert.match(html, /查看依据/); assert.match(html, /37/)
  assert.doesNotMatch(html, /account-36|10:00:36|assistant-evidence-link/)
})
test('expanded preview contains five unique references and full list pages exact original evidence', () => {
  const h = harness([]), props = { results: [fixture, fixture], onEvidence: value => { props.selected = value } }
  let tree = h.render(props)
  find(tree, node => node.type === 'button' && node.props['aria-expanded'] === false).props.onClick()
  tree = h.render(props)
  const preview = find(tree, node => node.props?.className === 'assistant-evidence-preview')
  assert.equal(React.Children.count(preview.props.children), 5)
  find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).join('').includes('查看全部')).props.onClick()
  tree = h.render(props)
  const modal = find(tree, node => node.props?.title === '全部查询依据')
  assert.equal(modal.props.open, true)
  const pagination = find(modal, node => node.props?.total === 37)
  pagination.props.onChange(4)
  tree = h.render(props)
  const last = find(tree, node => node.props?.className === 'assistant-evidence-page')
  assert.equal(React.Children.count(last.props.children), 7)
  const item = React.Children.toArray(last.props.children)[6]
  item.props.onEvidence(item.props.evidence)
  assert.equal(props.selected, refs[36]); assert.equal(h.render(props).props.children[2].props.open, false)
})
