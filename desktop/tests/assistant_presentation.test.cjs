const { test } = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path'), ts = require('typescript')
const React = require('react')
function load() { const filename = path.resolve(__dirname, '../src/services/assistantPresentation.ts'), exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText,
    { exports, Date, require }, { filename }); return exports }
const scope = {}, call = { id: 'opaque:1', name: 'search_execution_logs', arguments: {} }
const result = { tool: call.name, scope, data: { logs: [{ id: 'log:1' }] }, evidence: [], generatedAt: '', coverage: { truncated: false, warnings: [] } }
test('same tool step updates once and analysis settles before the first text delta', () => {
  const p = load(); let e = p.createAssistantEntry(1, '问题', scope, 100)
  e = p.beginAssistantTool(e, call, 110); assert.equal(e.steps.length, 2)
  e = p.completeAssistantTool(e, result, 120); assert.equal(e.steps.length, 2); assert.equal(e.steps[1].status, 'completed')
  assert.equal(e.answer, undefined); e = p.startAssistantAnswer(e, 130)
  assert.equal(e.phase, 'answering'); assert(e.steps.every(step => step.status !== 'running'))
  e = p.appendAssistantDelta(e, '首段'); assert.equal(e.answer, '首段'); assert.equal(e.phase, 'answering')
  e = p.finishAssistantEntry(e, 'completed', undefined, 200); assert.equal(e.phase, 'completed'); assert.equal(e.endedAt, 200)
})
test('partial body survives stopped or failed streams and late deltas do not resume them', () => {
  const p = load(); let e = p.startAssistantAnswer(p.createAssistantEntry(1, '问题', scope), 100)
  e = p.appendAssistantDelta(e, '已返回的内容'); e = p.finishAssistantEntry(e, 'stopped', '已停止', 200)
  assert.equal(p.appendAssistantDelta(e, '过期片段').answer, '已返回的内容')
  assert.equal(e.phase, 'stopped'); assert.equal(e.error, '已停止')
})
test('coverage warnings are not promoted to unconditional successful steps', () => {
  const p = load(); let e = p.beginAssistantTool(p.createAssistantEntry(1, '问题', scope), call)
  e = p.completeAssistantTool(e, { ...result, coverage: { truncated: true, warnings: ['部分日志未读取'] } })
  assert.equal(e.steps[1].status, 'warning'); assert.match(e.steps[1].detail, /部分日志未读取/)
  e = p.beginAssistantTool(e, call); assert.equal(e.steps.length, 3)
  e = p.finishAssistantEntry(e, 'failed', '查询失败'); assert.equal(e.steps[2].status, 'failed')
})

test('actual panel wires analysis completion before streamed body and retains it when stopped', async () => {
  const states = [], refs = []; let stateIndex = 0, refIndex = 0, params, rejectAnswer
  const hooks = { ...React, useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
    return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useRef(initial) { return refs[refIndex++] ??= { current: initial } }, useEffect() {}, useCallback: fn => fn }
  const shell = function Shell() {}, parts = { AssistantAvatar() {}, AssistantAnalysisTimeline() {} }
  const filename = path.resolve(__dirname, '../src/components/assistant/OperatingAssistant.tsx'), exports = {}
  const overrides = { react: hooks, '../../app/DesktopAuthContext': { useDesktopAuth: () => ({ session: { userId: 'fixture', userRole: 1 }, apiBaseUrl: 'https://fixture.example' }) },
    '../../services/assistantController': { createDefaultAssistantScope: () => ({}), askAssistant: input => { params = input; return new Promise((_resolve, reject) => { rejectAnswer = reject }) } },
    '../../services/assistantPresentation': load(), '../../services/assistantNavigation': {}, '../../services/assistantScope': { formatAssistantScope: () => '全部历史' },
    './AssistantResult': { AssistantResult() {} }, './AssistantDrawerShell': { AssistantDrawerShell: shell },
    './AssistantMarkdown': { AssistantMarkdown() {} }, './AssistantMessageParts': parts }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText, { exports, AbortController, Date,
      require: id => overrides[id] ?? require(id) }, { filename })
  const render = () => { stateIndex = 0; refIndex = 0; return exports.default({ open: true, onClose() {} }) }
  function find(node, predicate) { if (!node || typeof node !== 'object') return; if (predicate(node)) return node;
    for (const child of React.Children.toArray(node.props?.children)) { const result = find(child, predicate); if (result) return result } }
  let tree = render()
  find(tree, node => node.type === 'button' && String(node.props.children).includes('最近一天')).props.onClick()
  assert.equal(states[2][0].phase, 'analyzing'); assert.equal(states[2][0].answer, undefined)
  params.onToolStart(call); params.onToolResult(result); assert.equal(states[2][0].steps.length, 2)
  params.onAnswerStart(); params.onAnswerDelta('已经收到的首段')
  assert.equal(states[2][0].phase, 'answering'); assert.equal(states[2][0].answer, '已经收到的首段')
  assert(states[2][0].steps.every(step => step.status !== 'running'))
  tree = render(); const footer = tree.props.footer
  const stop = find(footer, node => React.Children.toArray(node.props?.children).includes('停止回答'))
  stop.props.onClick(); rejectAnswer(Error('aborted')); await new Promise(setImmediate)
  assert.equal(states[2][0].phase, 'stopped'); assert.equal(states[2][0].answer, '已经收到的首段'); assert.equal(states[3].length, 0)
  assert.equal(states[2].length, 1)
  tree = render()
  const entry = find(tree, node => node.props?.entry?.id === 1)
  entry.props.onRetry()
  assert.equal(states[2].length, 1); assert.equal(states[2][0].question, '最近一天的普通养号任务怎么样？')
  assert.equal(states[2][0].phase, 'analyzing')
  params.signal.throwIfAborted(); rejectAnswer(Error('fixture retry end')); await new Promise(setImmediate)
})
