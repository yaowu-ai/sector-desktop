const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

function load() {
  const filename = path.resolve(__dirname, '../src/components/assistant/AssistantMessageParts.tsx'), exports = {}
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText
  vm.runInNewContext(code, { exports, require, React }, { filename })
  return exports
}

test('assistant and user use lightweight non-image avatars', () => {
  const { AssistantAvatar } = load()
  const html = renderToStaticMarkup(React.createElement('div', null, React.createElement(AssistantAvatar, { kind: 'user' }), React.createElement(AssistantAvatar, { kind: 'assistant' })))
  assert.match(html, /assistant-avatar-user/); assert.match(html, /assistant-avatar-assistant/); assert.match(html, /aria-label="你"/); assert.match(html, /aria-label="运营助手"/)
  assert.doesNotMatch(html, /<img/)
})

test('analysis timeline exposes actual progress states and details', () => {
  const { AssistantAnalysisTimeline } = load()
  const html = renderToStaticMarkup(React.createElement(AssistantAnalysisTimeline, { running: true, steps: [
    { id: '1', label: '正在分析问题…', status: 'completed' },
    { id: '2', label: '读取普通养号统计', status: 'running' },
    { id: '3', label: '检索执行日志', status: 'failed', detail: '日志覆盖不完整' },
  ] }))
  assert.match(html, /正在分析问题/); assert.match(html, /读取普通养号统计/); assert.match(html, /日志覆盖不完整/); assert.match(html, /正在分析/)
})

test('completed timeline collapses as a compact summary', () => {
  const { AssistantAnalysisTimeline } = load()
  const html = renderToStaticMarkup(React.createElement(AssistantAnalysisTimeline, { running: false, steps: [{ id: '1', label: '查询完成', status: 'completed' }] }))
  assert.match(html, /分析完成/); assert.match(html, /1 个步骤/); assert.match(html, /is-completed/)
})

test('analysis remains completed when the later answer is stopped and coverage warnings stay distinct', () => {
  const { AssistantAnalysisTimeline } = load()
  const html = renderToStaticMarkup(React.createElement(AssistantAnalysisTimeline, { running: false, phase: 'stopped', steps: [
    { id: '1', label: '读取记录', status: 'warning', detail: '部分数据' },
  ] }))
  assert.match(html, /分析完成/); assert.match(html, /is-warning/); assert.doesNotMatch(html, /分析已停止/)
})
