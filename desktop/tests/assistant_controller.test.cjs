const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const scope = { startTs: '2026-11-29T12:00:00', endTs: '2026-11-30T12:00:00' }
const session = { accessToken: 'private-access', userRole: 1, userId: '7' }
const toolCall = (id = 'call-1', name = 'get_warmup_summary', args = {}) => ({ id, name, arguments: args })
const result = (tool = 'get_warmup_summary') => ({ tool, scope, generatedAt: '2026-11-30T12:01:00',
  data: { runs: { total: 3, completed: 2, failed: 1, skipped: 0, unfinished: 0 },
    actions: { videos: 20, likes: 3, follows: 1, comments: 2 }, accounts: 2 },
  evidence: [{ id: 'e1', kind: 'run', label: '账号A执行', runId: 'run-1', accountId: 'a', ...scope }],
  coverage: { truncated: false, warnings: [] } })

function harness(replies = [{ content: '已完成2次，有1次失败。', toolCalls: [] }], settings = {}) {
  const modules = new Map(), requests = [], invokes = [], timers = new Map()
  let timerId = 0
  const load = name => {
    if (modules.has(name)) return modules.get(name)
    const exports = {}; modules.set(name, exports)
    const file = path.resolve(__dirname, '../src/services', `${name}.ts`)
    const source = fs.readFileSync(file, 'utf8')
    const context = { exports, AbortController, AbortSignal, DOMException, Date, Number, URL, TextEncoder,
      setTimeout: settings.fakeTimers ? (callback, ms) => { timers.set(++timerId, { callback, ms }); return timerId } : setTimeout,
      clearTimeout: settings.fakeTimers ? id => timers.delete(id) : clearTimeout,
      fetch: async (url, options) => {
        requests.push({ url, ...options, json: JSON.parse(options.body) })
        if (settings.fetch) return settings.fetch(url, options)
        const reply = replies.shift(); if (reply instanceof Error) throw reply
        return { ok: true, status: 200, json: async () => ({ success: true, data: reply }) }
      },
      require: id => id === '@tauri-apps/api/core' ? { invoke: async (name, payload) => {
        invokes.push({ name, payload }); return settings.invoke ? settings.invoke(name, payload) : result(payload.request.name)
      } } : id === './desktopApi' ? { getDeviceFingerprint: () => 'device-7' } : load(id.replace('./', '')),
    }
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context, { filename: file })
    return exports
  }
  const controller = load('assistantController'), api = load('assistantApi')
  return { controller, api, requests, invokes, timers,
    ask: params => controller.askAssistant({ session, apiBaseUrl: 'https://sector.example/api/desktop/', question: '最近一天普通养号怎么样？', scope, ...params }) }
}

test('real controller closes tool round trips with matching IDs and local evidence', async () => {
  const h = harness([{ content: '', toolCalls: [toolCall()] }, { content: '有1次失败，依据[e1]。', toolCalls: [] }])
  const progress = [], results = []
  const answer = await h.ask({ onProgress: text => progress.push(text), onToolResult: value => results.push(value) })
  assert.equal(answer.answer, '有1次失败，依据[e1]。')
  assert.equal(h.invokes.length, 1); assert.equal(h.invokes[0].name, 'query_assistant')
  assert.equal(h.invokes[0].payload.request.args.startTs, scope.startTs)
  assert.equal(h.invokes[0].payload.request.args.endTs, scope.endTs)
  assert.equal(h.requests[1].json.messages[1].toolCalls[0].id, 'call-1')
  assert.equal(h.requests[1].json.messages[2].toolCallId, 'call-1')
  assert.equal(JSON.parse(h.requests[1].json.messages[2].content).data.runs.failed, 1)
  assert.equal(answer.results.length, 1); assert.equal(results.length, 1)
  assert(progress.some(value => value.includes('统计')))
  assert.equal(h.requests[0].headers.Authorization, 'Bearer private-access')
  assert.equal(h.requests[0].url, 'https://sector.example/api/desktop/assistant/turn')
  assert.equal(h.requests[0].json.deviceFingerprint, 'device-7')
  assert.equal(Object.hasOwn(h.requests[0].json, 'analysisOnly'), false)
  assert(h.requests.every(request => request.url.endsWith('/assistant/turn')))
  assert(!h.requests[0].body.includes('private-access'))
})

test('follow-up retains previous complete turns and fixed scope without mutating caller history', async () => {
  const history = [{ role: 'user', content: '最近一天怎么样？' }, { role: 'assistant', content: '有1次失败。' }]
  const before = JSON.stringify(history)
  const h = harness([{ content: '', toolCalls: [toolCall('second', 'search_execution_logs', { keyword: 'timeout' })] }, { content: '连接超时。', toolCalls: [] }])
  const reply = await h.ask({ history, question: '失败的具体原因呢？' })
  assert.equal(JSON.stringify(history), before)
  assert.equal(h.requests[0].json.messages[0].content, history[0].content)
  assert.equal(h.requests[0].json.messages[2].content, '失败的具体原因呢？')
  assert.equal(h.invokes[0].payload.request.args.startTs, scope.startTs)
  assert.equal(h.invokes[0].payload.request.args.keyword, 'timeout')
  assert.equal(reply.history.at(-1).content, '连接超时。')
})

test('customers and malformed queries fail before HTTP or local reads', async () => {
  const h = harness()
  for (const params of [{ session: { ...session, userRole: 2 } }, { question: ' ' },
    { scope: { ...scope, startTs: '2026-02-30T12:00:00' } },
    { scope: { ...scope, startTs: scope.endTs, endTs: scope.startTs } },
    { scope: { ...scope, startTs: scope.endTs } },
    { scope: { startTs: scope.startTs } }, { scope: { endTs: scope.endTs } }]) {
    await assert.rejects(h.ask(params))
  }
  assert.equal(h.requests.length, 0); assert.equal(h.invokes.length, 0)
})

test('unknown tools, unexpected parameters and partial date pairs never reach Tauri', async () => {
  for (const call of [toolCall('x', 'run_python_script'), toolCall('x', 'get_warmup_summary', { sql: 'DROP TABLE action_log' }),
    toolCall('x', 'get_warmup_summary', { limit: 101 }),
    toolCall('x', 'get_warmup_summary', { startTs: '2025-01-01T00:00:00' }),
    toolCall('x', 'list_warmup_runs', { status: 'running' }),
    toolCall('x', 'get_run_details', {})]) {
    const h = harness([{ content: '', toolCalls: [call] }])
    await assert.rejects(h.ask()); assert.equal(h.invokes.length, 0)
  }
})

test('failed turns do not mutate usable history or execute side-effect tools', async () => {
  const history = [{ role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回答' }]
  const before = JSON.stringify(history)
  const h = harness([{ content: '', toolCalls: [toolCall()] }], { invoke: async () => { throw new Error('database busy') } })
  await assert.rejects(h.ask({ history }), /database busy|读取|查询/)
  assert.equal(JSON.stringify(history), before)
  assert(h.invokes.every(call => call.name === 'query_assistant'))
})

test('loop exhaustion is bounded and cannot spill into any execution command', async () => {
  const h = harness(Array.from({ length: 7 }, (_, index) => ({ content: '', toolCalls: [toolCall(`call-${index}`, 'get_warmup_summary', { limit: index + 1 })] })))
  await assert.rejects(h.ask(), /上限|步骤|范围|预算/)
  assert.equal(h.requests.length, 3)
  assert.equal(h.invokes.length, 3)
  assert(h.invokes.every(call => call.name === 'query_assistant'))
})

test('tool call budget refuses a batch beyond six calls', async () => {
  const replies = Array.from({ length: 4 }, (_, round) => ({ content: '',
    toolCalls: Array.from({ length: 4 }, (_, item) => toolCall(`${round}-${item}`, 'get_warmup_summary', { limit: round * 4 + item + 1 })) }))
  const h = harness(replies)
  await assert.rejects(h.ask(), /上限|步骤|范围|预算/)
  assert.equal(h.invokes.length, 4)
})

test('cancellation during local reads rejects promptly and never sends the stale result', async () => {
  const stop = new AbortController(); let finish
  const h = harness([{ content: '', toolCalls: [toolCall()] }], { invoke: () => new Promise(resolve => { finish = resolve }) })
  const promise = h.ask({ signal: stop.signal })
  while (!finish) await new Promise(setImmediate)
  stop.abort()
  await assert.rejects(promise, error => error.name === 'AbortError')
  finish(result()); await new Promise(setImmediate)
  assert.equal(h.requests.length, 1)
})

test('pre-cancelled requests do not call HTTP or Tauri', async () => {
  const h = harness(), stop = new AbortController(); stop.abort()
  await assert.rejects(h.ask({ signal: stop.signal }), error => error.name === 'AbortError')
  assert.equal(h.requests.length, 0); assert.equal(h.invokes.length, 0)
})

test('HTTP and local result size boundaries fail locally with readable errors', async () => {
  const broken = harness([], { fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: false, desc: '当前用户无权限' }) }) })
  await assert.rejects(broken.ask(), /当前用户无权限/)
  const huge = harness([{ content: '', toolCalls: [toolCall()] }], { invoke: async () => ({ ...result(), data: { text: '中'.repeat(20000) } }) })
  await assert.rejects(huge.ask(), /过大|超出|范围/)
  assert.equal(huge.requests.length, 1)
})

test('network timeout is local to assistant and releases its timer', async () => {
  const h = harness([], { fakeTimers: true, fetch: (_, options) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
  }) })
  const pending = h.ask()
  await new Promise(setImmediate)
  const timer = [...h.timers.values()].find(value => value.ms === 35000)
  assert(timer); timer.callback()
  await assert.rejects(pending, /超时/)
  assert.equal(h.timers.size, 0)
})

test('history trimming retains complete turns and rejects orphan tool messages', async () => {
  const history = Array.from({ length: 12 }, (_, i) => [{ role: 'user', content: `问题${i}` }, { role: 'assistant', content: `回答${i}` }]).flat()
  const h = harness([{ content: '', toolCalls: [toolCall()] }, { content: '新查询回答。', toolCalls: [] }]), reply = await h.ask({ history })
  assert(reply.history.length <= 20)
  assert.equal(h.requests[0].json.messages[0].role, 'user')
  assert.equal(reply.history.at(-1).role, 'assistant')
  const orphan = harness()
  await assert.rejects(orphan.ask({ history: [{ role: 'tool', content: '{}', toolCallId: 'unknown' }] }))
  assert.equal(orphan.requests.length, 0)
})

test('default scope is all retained history without an implicit date window', () => {
  const h = harness(), now = new Date(2026, 10, 30, 12, 34, 56)
  const value = h.controller.createDefaultAssistantScope(now)
  assert.equal(JSON.stringify(value), '{}')
})

test('mismatched local scope cannot become evidence for another time range', async () => {
  const h = harness([{ content: '', toolCalls: [toolCall()] }], {
    invoke: async () => ({ ...result(), scope: { ...scope, startTs: '2026-11-28T12:00:00' } }),
  })
  await assert.rejects(h.ask(), /范围|不一致/)
  assert.equal(h.requests.length, 1)
})

test('the active scope is copied before asynchronous HTTP and tool work', async () => {
  const original = { ...scope }
  const h = harness([{ content: '', toolCalls: [toolCall()] }, { content: '范围固定。', toolCalls: [] }])
  await h.ask({ scope: original, onProgress: () => { original.startTs = '2026-11-28T12:00:00' } })
  assert.equal(h.invokes[0].payload.request.args.startTs, scope.startTs)
  assert.equal(h.requests[1].json.context.scope.startTs, scope.startTs)
})

test('duplicate model tool IDs in one pending batch are rejected before local reads', async () => {
  const h = harness([{ content: '', toolCalls: [toolCall('same'), toolCall('same')] }])
  await assert.rejects(h.ask(), /重复/)
  assert.equal(h.invokes.length, 0)
})

test('a streaming response cannot exceed the assistant byte budget', async () => {
  let cancelled = false, released = false, sent = false
  const h = harness([], { fetch: async () => ({ ok: true, status: 200,
    body: { getReader: () => ({ read: async () => sent ? { done: true } : (sent = true, { done: false, value: new Uint8Array(256 * 1024 + 1) }),
      cancel: async () => { cancelled = true }, releaseLock: () => { released = true } }) },
  }) })
  await assert.rejects(h.ask(), /响应过大/)
  assert(cancelled && released)
})

test('an answer without a current query or matching historical evidence is refused', async () => {
  const h = harness([{ content: '运行很好，成功率100%。', toolCalls: [] }])
  await assert.rejects(h.ask(), /证据|可核验|查询/)
  assert.equal(h.invokes.length, 0)
})

function evidenceHistory(evidenceScope = scope) {
  return [{ role: 'user', content: '前一个问题' }, { role: 'assistant', content: '', toolCalls: [toolCall('past', 'get_warmup_summary', evidenceScope)] },
    { role: 'tool', toolCallId: 'past', content: JSON.stringify({ ...result(), scope: evidenceScope }) },
    { role: 'assistant', content: '有1次失败。' }]
}

test('a follow-up may reuse complete matching-scope evidence', async () => {
  const h = harness([{ content: '根据上一轮查询，有1次失败。', toolCalls: [] }])
  const answer = await h.ask({ history: evidenceHistory(), question: '把结果简短说一下' })
  assert.equal(answer.answer, '根据上一轮查询，有1次失败。')
  assert.equal(h.invokes.length, 0)
})

test('old-scope evidence cannot substantiate a different period or account', async () => {
  for (const old of [{ ...scope, startTs: '2026-11-28T12:00:00' }, { ...scope, accountId: 'other' }]) {
    const h = harness([{ content: '旧范围的答案。', toolCalls: [] }])
    await assert.rejects(h.ask({ history: evidenceHistory(old) }), /证据|可核验|查询/)
  }
})

test('provider opaque call IDs allow dots and colons and reuse after completion', async () => {
  const id = 'functions.get_warmup_summary:0'
  const h = harness([{ content: '', toolCalls: [toolCall(id, 'get_warmup_summary', { limit: 1 })] }, { content: '', toolCalls: [toolCall(id, 'get_warmup_summary', { limit: 2 })] },
    { content: '两次查询完成。', toolCalls: [] }])
  const answer = await h.ask()
  assert.equal(answer.results.length, 2)
  assert.equal(h.requests[2].json.messages[4].toolCallId, id)
})

function largeHistory({ turns, calls, text }) {
  return Array.from({ length: turns }, (_, index) => [
    { role: 'user', content: `问题${index}` },
    { role: 'assistant', content: '', toolCalls: Array.from({ length: calls }, (_, item) => toolCall(`history-${index}-${item}`, 'get_warmup_summary', scope)) },
    ...Array.from({ length: calls }, (_, item) => ({ role: 'tool', toolCallId: `history-${index}-${item}`,
      content: JSON.stringify({ ...result(), data: { text } }) })),
    { role: 'assistant', content: `回答${index}` },
  ]).flat()
}

test('serialized-character budget prunes only whole old turns before the real request', async () => {
  const history = largeHistory({ turns: 2, calls: 4, text: 'x'.repeat(20000) })
  const before = JSON.stringify(history)
  assert(history.length < 20 && before.length > 150000)
  const h = harness([{ content: '沿用最近一次证据。', toolCalls: [] }])
  const reply = await h.ask({ history })
  const messages = h.requests[0].json.messages
  assert.equal(messages[0].content, '问题1')
  assert(JSON.stringify(messages).length <= 150000)
  assert(reply.history[0].content === '问题1' && reply.history.at(-1).role === 'assistant')
  assert.equal(JSON.stringify(history), before)
})

test('UTF8 budget prunes complete tool batches even below the character limit', async () => {
  const history = largeHistory({ turns: 3, calls: 3, text: '中'.repeat(9000) })
  const before = JSON.stringify(history)
  assert(history.length < 20 && before.length < 150000 && Buffer.byteLength(before, 'utf8') > 220000)
  const h = harness([{ content: '最近证据仍可查询。', toolCalls: [] }])
  const reply = await h.ask({ history })
  assert.equal(h.requests[0].json.messages[0].content, '问题1')
  assert(Buffer.byteLength(JSON.stringify(h.requests[0].json.messages), 'utf8') <= 220000)
  assert(Buffer.byteLength(JSON.stringify(reply.history), 'utf8') <= 220000)
  assert.equal(JSON.stringify(history), before)
})

test('oversized active query stops without mutating previous valid history', async () => {
  const history = evidenceHistory(), before = JSON.stringify(history)
  const h = harness(Array.from({ length: 3 }, (_, index) => ({ content: '', toolCalls:
    Array.from({ length: 4 }, (_, item) => toolCall(`${index}-${item}`, 'get_warmup_summary', { limit: index * 4 + item + 1 })) })),
  { invoke: async () => ({ ...result(), data: { text: 'x'.repeat(20000) } }) })
  await assert.rejects(h.ask({ history }), /过大|较多|范围|上限|预算/)
  assert.equal(h.requests.length, 2)
  assert.equal(h.invokes.length, 4)
  assert.equal(JSON.stringify(history), before)
})

test('an all-history question sends no implicit or undefined date filters', async () => {
  const h = harness([{ content: '', toolCalls: [toolCall()] }, { content: '根据当前保留的全部记录。', toolCalls: [] }],
    { invoke: async (_, payload) => ({ ...result(payload.request.name), scope: {} }) })
  const answer = await h.ask({ scope: {}, question: '所有普通养号任务怎么样？' })
  const args = h.invokes[0].payload.request.args
  assert.equal(Object.hasOwn(args, 'startTs'), false)
  assert.equal(Object.hasOwn(args, 'endTs'), false)
  assert.equal(JSON.stringify(h.requests[0].json.context.scope), '{}')
  assert.equal(JSON.stringify(answer.results[0].scope), '{}')
})

test('explicit six-month windows are valid in context and model queries', async () => {
  const wide = { startTs: '2026-05-01T00:00:00', endTs: '2026-11-01T00:00:00' }
  for (const [context, args] of [[{}, wide], [wide, {}]]) {
    const h = harness([{ content: '', toolCalls: [toolCall('wide', 'get_warmup_summary', args)] }, { content: '半年记录已查询。', toolCalls: [] }],
      { invoke: async () => ({ ...result(), scope: wide }) })
    await h.ask({ scope: context })
    assert.equal(h.invokes[0].payload.request.args.startTs, wide.startTs)
    assert.equal(h.invokes[0].payload.request.args.endTs, wide.endTs)
  }
})

test('missing result bounds cannot masquerade as an explicit query and vice versa', async () => {
  for (const [requested, returned] of [[scope, {}], [{}, scope]]) {
    const h = harness([{ content: '', toolCalls: [toolCall()] }], { invoke: async () => ({ ...result(), scope: returned }) })
    await assert.rejects(h.ask({ scope: requested }), /范围|不一致/)
    assert.equal(h.requests.length, 1)
  }
})

test('all-history access can follow up on a previous narrower query', async () => {
  const h = harness([{ content: '上一轮指定时间中有1次失败。', toolCalls: [] }])
  const answer = await h.ask({ scope: {}, history: evidenceHistory(), question: '把刚才的结果简短说一下' })
  assert.equal(answer.answer, '上一轮指定时间中有1次失败。')
  assert.equal(h.invokes.length, 0)
})

test('account-only access reuses prior dated evidence only for the same account', async () => {
  const previous = evidenceHistory({ ...scope, accountId: 'a' })
  const yes = harness([{ content: '账号a上一轮结果。', toolCalls: [] }])
  await yes.ask({ scope: { accountId: 'a' }, history: previous })
  const no = harness([{ content: '不应复用账号a的结果。', toolCalls: [] }])
  await assert.rejects(no.ask({ scope: { accountId: 'b' }, history: previous }), /证据|可核验|查询/)
})

test('partial or request-mismatched historical evidence cannot ground a global answer', async () => {
  const partial = evidenceHistory({ startTs: scope.startTs })
  const mismatched = evidenceHistory()
  mismatched[2].content = JSON.stringify({ ...result(), scope: {} })
  for (const history of [partial, mismatched]) {
    const h = harness([{ content: '没有有效范围证据的答案。', toolCalls: [] }])
    await assert.rejects(h.ask({ scope: {}, history }), /证据|可核验|查询/)
  }
})

test('context-filled tool arguments are retained as the executed query for later global follow-up', async () => {
  const first = harness([{ content: '', toolCalls: [toolCall()] }, { content: '指定时段查询完成。', toolCalls: [] }])
  const answer = await first.ask()
  const call = answer.history.find(message => message.role === 'assistant' && message.toolCalls)?.toolCalls[0]
  assert.equal(call.arguments.startTs, scope.startTs)
  assert.equal(call.arguments.endTs, scope.endTs)
  const next = harness([{ content: '沿用刚才指定时段的结果。', toolCalls: [] }])
  await next.ask({ scope: {}, history: answer.history, question: '刚才哪些需要关注？' })
  assert.equal(next.invokes.length, 0)
})

test('cached global follow-up returns original query scope, evidence and observation time', async () => {
  const first = harness([{ content: '', toolCalls: [toolCall()] }, { content: '指定时段有1次失败。', toolCalls: [] }])
  const original = await first.ask()
  const before = JSON.stringify(original.history)
  const followUp = harness([{ content: '刚才指定时段有1次失败。', toolCalls: [] }])
  const reply = await followUp.ask({ scope: {}, history: original.history, question: '刚才的情况再简短说一下' })
  assert.equal(followUp.invokes.length, 0)
  assert.equal(reply.results.length, 1)
  assert.equal(JSON.stringify(reply.results[0].scope), JSON.stringify(scope))
  assert.equal(reply.results[0].generatedAt, original.results[0].generatedAt)
  assert.equal(reply.results[0].evidence[0].id, original.results[0].evidence[0].id)
  assert(reply.results[0].coverage.warnings.includes('引用上轮查询结果，未重新查询'))
  assert.equal(JSON.stringify(original.history), before)
  assert(!original.results[0].coverage.warnings.includes('引用上轮查询结果，未重新查询'))
})

test('cached comparison evidence retains each actual range and keeps original coverage warnings', async () => {
  const secondScope = { startTs: '2026-11-28T12:00:00', endTs: scope.startTs }
  const firstTurn = evidenceHistory(), secondTurn = evidenceHistory(secondScope)
  const second = JSON.parse(secondTurn[2].content)
  second.coverage.warnings.push('部分日志已清理')
  secondTurn[2].content = JSON.stringify(second)
  const h = harness([{ content: '沿用前面两个时段的记录进行比较。', toolCalls: [] }])
  const reply = await h.ask({ scope: {}, history: [...firstTurn, ...secondTurn] })
  assert.equal(reply.results.length, 2)
  assert.equal(reply.results[0].scope.startTs, scope.startTs)
  assert.equal(reply.results[1].scope.startTs, secondScope.startTs)
  assert(reply.results[1].coverage.warnings.includes('部分日志已清理'))
  assert(reply.results.every(value => value.coverage.warnings.includes('引用上轮查询结果，未重新查询')))
})


test('identical normalized queries with different IDs and property order are not read twice', async () => {
  const h = harness([{ content: '', toolCalls: [toolCall('one', 'list_execution_records', { dataset: 'actions', recordStatus: 'error' })] },
    { content: '', toolCalls: [toolCall('two', 'list_execution_records', { recordStatus: 'error', dataset: 'actions' })] }])
  await assert.rejects(h.ask(), /重复查询/)
  assert.equal(h.requests.length, 2)
  assert.equal(h.invokes.length, 1)
})

test('new evidence tools pass raw error filters and continuation without treating them as run status', async () => {
  const args = { dataset: 'actions', recordStatus: 'error', groupBy: 'detail', cursor: '{"snapshot":500,"position":30}', limit: 20 }
  const h = harness([{ content: '', toolCalls: [toolCall('errors', 'summarize_execution_records', args)] }, { content: '完整统计100条错误。', toolCalls: [] }])
  await h.ask()
  assert.equal(h.invokes[0].payload.request.args.recordStatus, 'error')
  assert.equal(h.invokes[0].payload.request.args.cursor, args.cursor)
})
