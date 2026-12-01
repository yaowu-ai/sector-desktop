const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

const scope = { startTs: '2026-11-29T12:00:00', endTs: '2026-11-30T12:00:00' }
const session = { accessToken: 'private-access', userRole: 1, userId: '7' }
const call = { id: 'functions.get_warmup_summary:0', name: 'get_warmup_summary', arguments: scope }
const result = { tool: call.name, scope, generatedAt: '2026-11-30T12:01:00', data: { completed: 2 },
  evidence: [], coverage: { truncated: false, warnings: [] } }
const frame = value => `data: ${JSON.stringify(value)}\n\n`

function harness(settings = {}) {
  const modules = new Map(), requests = [], invokes = [], timers = new Map(), trace = []
  const replies = settings.replies ?? [{ content: '', toolCalls: [call] }, { content: '分析已完成', toolCalls: [] }]
  let stream, timerId = 0, cancelled = false
  const body = new ReadableStream({ start(controller) { stream = controller }, cancel() { cancelled = true } })
  const load = name => {
    if (modules.has(name)) return modules.get(name)
    const exports = {}; modules.set(name, exports)
    const file = path.resolve(__dirname, '../src/services', `${name}.ts`)
    const source = fs.readFileSync(file, 'utf8')
    vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, {
      exports, AbortController, AbortSignal, DOMException, Date, Number, URL, TextEncoder, TextDecoder,
      setTimeout: settings.fakeTimers ? (callback, ms) => { timers.set(++timerId, { callback, ms }); return timerId } : setTimeout,
      clearTimeout: settings.fakeTimers ? id => timers.delete(id) : clearTimeout,
      fetch: async (url, options) => {
        const request = { url, ...options, json: JSON.parse(options.body) }; requests.push(request)
        trace.push(url.endsWith('/answer') ? 'answer-request' : 'analysis-request')
        if (settings.fetch) return settings.fetch(request, { body })
        if (url.endsWith('/answer')) return new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } })
        return new Response(JSON.stringify({ success: true, data: replies.shift() }), { headers: { 'Content-Type': 'application/json' } })
      },
      require: id => id === '@tauri-apps/api/core' ? { invoke: async (name, payload) => {
        invokes.push({ name, payload }); trace.push('local-query')
        return settings.invoke ? settings.invoke(name, payload) : result
      } } : id === './desktopApi' ? { getDeviceFingerprint: () => 'device-7' } : load(id.replace('./', '')),
    }, { filename: file })
    return exports
  }
  const api = load('assistantApi'), controller = load('assistantController')
  const deltas = []
  return { api, controller, requests, invokes, trace, deltas, timers, wasCancelled: () => cancelled,
    send: text => stream.enqueue(typeof text === 'string' ? new TextEncoder().encode(text) : text),
    close: () => stream.close(),
    ask: params => controller.askAssistant({ session, apiBaseUrl: 'https://sector.example/api/desktop/', question: '最近一天怎么样？', scope,
      onToolStart: tool => trace.push(`tool-start:${tool.id}`), onToolResult: () => trace.push('tool-result'),
      onAnswerStart: () => trace.push('answer-start'), onAnswerDelta: delta => { deltas.push(delta); trace.push(`delta:${delta}`) }, ...params }),
  }
}

async function until(predicate) {
  for (let index = 0; index < 200; index++) { if (predicate()) return; await new Promise(setImmediate) }
  assert.fail('Expected async progress did not occur')
}

test('genuine final stream begins after tools and yields its first delta before done', async () => {
  const h = harness(), history = [], before = JSON.stringify(history)
  let completed = false
  const pending = h.ask({ history }).then(value => { completed = true; return value })
  await until(() => h.requests.some(request => request.url.endsWith('/answer')))
  assert.deepEqual(h.trace, ['analysis-request', `tool-start:${call.id}`, 'local-query', 'tool-result', 'analysis-request', 'answer-start', 'answer-request'])
  assert(h.requests.slice(0, 2).every(request => request.json.analysisOnly === true))
  const final = h.requests[2]
  assert.equal(final.headers.Accept, 'text/event-stream')
  assert.equal(final.headers.Authorization, 'Bearer private-access')
  assert.equal(final.json.deviceFingerprint, 'device-7')
  assert.equal(Object.hasOwn(final.json, 'analysisOnly'), false)
  assert.equal(final.json.messages.at(-1).role, 'tool')
  assert(!final.body.includes('分析已完成'))
  h.send(frame({ type: 'delta', delta: '最近一天' }))
  await until(() => h.deltas.length === 1)
  assert.equal(completed, false)
  assert.equal(JSON.stringify(history), before)
  h.send(frame({ type: 'delta', delta: '完成2次。' }) + frame({ type: 'done' }))
  const answer = await pending
  assert.equal(answer.answer, '最近一天完成2次。')
  assert.equal(answer.history.at(-1).content, answer.answer)
  assert.equal(answer.history.filter(message => message.role === 'assistant' && !message.toolCalls).length, 1)
  assert.equal(h.trace.filter(item => item === 'answer-start').length, 1)
  assert.equal(answer.results[0].generatedAt, result.generatedAt)
  assert(h.wasCancelled())
})

test('SSE parser handles split UTF8 bytes, CRLF frames, comments and multiple data lines', async () => {
  const h = harness(), pending = h.ask()
  await until(() => h.requests.length === 3)
  const text = ': keepalive\r\n\r\nevent: answer\r\ndata: {"type":"delta",\r\ndata: "delta":"你好🌟"}\r\n\r\n' + frame({ type: 'done' })
  for (const byte of new TextEncoder().encode(text)) h.send(new Uint8Array([byte]))
  const answer = await pending
  assert.equal(answer.answer, '你好🌟')
  assert.deepEqual(h.deltas, ['你好🌟'])
})

test('a first-turn planner acknowledgement cannot open the answer phase without evidence', async () => {
  const h = harness({ replies: [{ content: '分析已完成', toolCalls: [] }] })
  await assert.rejects(h.ask(), /证据|可核验/)
  assert.equal(h.requests.length, 1)
  assert.equal(h.trace.includes('answer-start'), false)
  assert.equal(h.deltas.length, 0)
})

test('cached evidence grounds streaming follow-ups and keeps actual scope with a reuse warning', async () => {
  const history = [{ role: 'user', content: '此前的问题' }, { role: 'assistant', content: '', toolCalls: [call] },
    { role: 'tool', toolCallId: call.id, content: JSON.stringify(result) }, { role: 'assistant', content: '完成2次。' }]
  const h = harness({ replies: [{ content: '分析已完成', toolCalls: [] }] }), pending = h.ask({ history, scope: {} })
  await until(() => h.requests.length === 2)
  h.send(frame({ type: 'delta', delta: '沿用上次查询，完成2次。' }) + frame({ type: 'done' }))
  const answer = await pending
  assert.equal(h.invokes.length, 0)
  assert.equal(answer.results[0].scope.startTs, scope.startTs)
  assert(answer.results[0].coverage.warnings.includes('引用上轮查询结果，未重新查询'))
})

test('partial stream error never commits history and no synthetic done is accepted', async () => {
  const history = [{ role: 'user', content: '旧问题' }, { role: 'assistant', content: '旧回答' }], before = JSON.stringify(history)
  const h = harness(), pending = h.ask({ history })
  const rejected = assert.rejects(pending, /生成中断/)
  await until(() => h.requests.length === 3)
  h.send(frame({ type: 'delta', delta: '部分回答' }) + frame({ type: 'error', message: '生成中断，请重试' }))
  await rejected
  assert.deepEqual(h.deltas, ['部分回答'])
  assert.equal(JSON.stringify(history), before)
  assert(h.wasCancelled())
})

test('closed streams and unframed done data are rejected as incomplete', async () => {
  for (const suffix of ['', 'data: {"type":"done"}\n']) {
    const h = harness(), pending = h.ask(), rejected = assert.rejects(pending, /中断|完整|结束/)
    await until(() => h.requests.length === 3)
    h.send(frame({ type: 'delta', delta: '部分回答' }) + suffix); h.close()
    await rejected
  }
})

test('malformed frames and overlong answers fail without delivering invalid delta', async () => {
  for (const value of ['data: not-json\n\n', frame({ type: 'delta', delta: 4 }), frame({ type: 'unknown' }), frame({ type: 'delta', delta: 'x'.repeat(8193) })]) {
    const h = harness(), pending = h.ask(), rejected = assert.rejects(pending, /格式|过长|上限/)
    await until(() => h.requests.length === 3)
    h.send(value)
    await rejected
    assert.equal(h.deltas.length, 0)
    assert(h.wasCancelled())
  }
})

test('wire byte limit includes comments and is independent from answer length', async () => {
  const h = harness(), pending = h.ask(), rejected = assert.rejects(pending, /过大|上限/)
  await until(() => h.requests.length === 3)
  h.send(':'.repeat(256 * 1024 + 1))
  await rejected
  assert.equal(h.deltas.length, 0)
})

test('cancellation during a stalled answer read rejects promptly and prevents stale deltas', async () => {
  const stop = new AbortController(), h = harness(), history = [], before = JSON.stringify(history)
  const pending = h.ask({ signal: stop.signal, history }), rejected = assert.rejects(pending, error => error.name === 'AbortError')
  await until(() => h.requests.length === 3)
  h.send(frame({ type: 'delta', delta: '第一段' }))
  await until(() => h.deltas.length === 1)
  stop.abort()
  await rejected
  assert(h.wasCancelled())
  assert.throws(() => h.send(frame({ type: 'delta', delta: '不应出现' })))
  assert.deepEqual(h.deltas, ['第一段'])
  assert.equal(JSON.stringify(history), before)
})

test('aborting in a delta callback suppresses later frames in the same chunk', async () => {
  const stop = new AbortController(), h = harness(), deltas = []
  const pending = h.ask({ signal: stop.signal, onAnswerDelta: delta => { deltas.push(delta); stop.abort() } })
  const rejected = assert.rejects(pending, error => error.name === 'AbortError')
  await until(() => h.requests.length === 3)
  h.send(frame({ type: 'delta', delta: '第一段' }) + frame({ type: 'delta', delta: '后续段' }) + frame({ type: 'done' }))
  await rejected
  assert.deepEqual(deltas, ['第一段'])
})

test('aborting in answer-start callback sends no final request and emits no delta', async () => {
  const stop = new AbortController(), h = harness()
  await assert.rejects(h.ask({ signal: stop.signal, onAnswerStart: () => stop.abort() }), error => error.name === 'AbortError')
  assert.equal(h.requests.length, 2)
  assert.equal(h.deltas.length, 0)
})

test('pre-stream JSON errors use the existing envelope, successful JSON cannot impersonate SSE', async () => {
  for (const success of [false, true]) {
    const h = harness({ fetch: async request => request.url.endsWith('/answer')
      ? new Response(JSON.stringify(success ? { success: true, data: { content: 'fake', toolCalls: [] } } : { success: false, desc: '当前技术员授权已失效' }),
        { headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ success: true, data: request.json.messages.length === 1 ? { content: '', toolCalls: [call] } : { content: '分析已完成', toolCalls: [] } })) })
    await assert.rejects(h.ask(), success ? /流式|格式/ : /授权已失效/)
    assert.equal(h.deltas.length, 0)
  }
})

test('answer stream uses its own turn timeout and releases both request and total timers', async () => {
  const h = harness({ fakeTimers: true }), pending = h.ask(), rejected = assert.rejects(pending, /超时/)
  await until(() => h.requests.length === 3)
  const timeout = [...h.timers.values()].find(value => value.ms === 35000)
  assert(timeout); timeout.callback()
  await rejected
  assert.equal(h.timers.size, 0)
  assert(h.wasCancelled())
})

test('answer phase waits for a delayed local query and late results cannot revive a cancelled analysis', async () => {
  let finish
  const h = harness({ invoke: () => new Promise(resolve => { finish = resolve }) }), stop = new AbortController()
  const pending = h.ask({ signal: stop.signal }), rejected = assert.rejects(pending, error => error.name === 'AbortError')
  await until(() => finish)
  assert.equal(h.trace.includes('answer-start'), false)
  assert.equal(h.trace.includes('tool-result'), false)
  assert.equal(h.deltas.length, 0)
  stop.abort(); await rejected
  finish(result); await new Promise(setImmediate)
  assert.equal(h.requests.length, 1)
  assert.equal(h.trace.includes('answer-start'), false)
  assert.equal(h.trace.includes('tool-result'), false)
})

test('cancellation from a tool-start callback prevents even the local query', async () => {
  const stop = new AbortController(), h = harness()
  await assert.rejects(h.ask({ signal: stop.signal, onToolStart: () => stop.abort() }), error => error.name === 'AbortError')
  assert.equal(h.invokes.length, 0)
  assert.equal(h.requests.length, 1)
  assert.equal(h.trace.includes('answer-start'), false)
})

test('total analysis deadline still covers the final answer stream', async () => {
  const h = harness({ fakeTimers: true }), pending = h.ask(), rejected = assert.rejects(pending, /耗时过长/)
  await until(() => h.requests.length === 3)
  const deadline = [...h.timers.values()].find(value => value.ms === 120000)
  assert(deadline); deadline.callback()
  await rejected
  assert.equal(h.timers.size, 0)
  assert(h.wasCancelled())
})

test('invalid UTF8 and mid-codepoint EOF never deliver replacement-character answers', async () => {
  for (const bytes of [new Uint8Array([0xff]), new Uint8Array([0xe4, 0xb8])]) {
    const h = harness(), pending = h.ask(), rejected = assert.rejects(pending)
    await until(() => h.requests.length === 3)
    h.send(bytes); h.close()
    await rejected
    assert.equal(h.deltas.length, 0)
  }
})

test('exactly 8192 answer characters are accepted, a subsequent delta over the cap is withheld', async () => {
  const yes = harness(), done = yes.ask()
  await until(() => yes.requests.length === 3)
  yes.send(frame({ type: 'delta', delta: 'x'.repeat(8192) }) + frame({ type: 'done' }))
  assert.equal((await done).answer.length, 8192)
  const no = harness(), pending = no.ask(), rejected = assert.rejects(pending, /长度上限/)
  await until(() => no.requests.length === 3)
  no.send(frame({ type: 'delta', delta: 'x'.repeat(8192) }) + frame({ type: 'delta', delta: 'y' }))
  await rejected
  assert.equal(no.deltas.length, 1)
  assert.equal(no.deltas[0].length, 8192)
})


test('a repeated query ends planning and streams one answer without another local read', async () => {
  const h = harness({ replies: [{ content: '', toolCalls: [call] },
    { content: '', toolCalls: [{ ...call, id: 'new-id-same-query' }] }] })
  const pending = h.ask()
  await until(() => h.requests.length === 3)
  assert.equal(h.invokes.length, 1)
  assert.equal(h.requests.filter(r => r.url.endsWith('/turn')).length, 2)
  assert.equal(h.requests.filter(r => r.url.endsWith('/answer')).length, 1)
  assert.match(h.requests[2].json.messages.at(-1).content, /重复查询/)
  h.send(frame({ type: 'delta', delta: '已有依据的结论。' }) + frame({ type: 'done' }))
  assert.equal((await pending).answer, '已有依据的结论。')
})

test('three distinct planning rounds reserve exactly one final answer request', async () => {
  const h = harness({ replies: Array.from({ length: 3 }, (_, i) => ({ content: '', toolCalls: [
    { ...call, id: `page-${i}`, arguments: { ...scope, limit: i + 1 } },
  ] })) })
  const pending = h.ask()
  await until(() => h.requests.length === 4)
  h.send(frame({ type: 'delta', delta: '基于当前证据回答，剩余明细未读取。' }) + frame({ type: 'done' }))
  await pending
  assert.equal(h.invokes.length, 3)
  assert.equal(h.requests.filter(r => r.url.endsWith('/turn')).length, 3)
  assert.equal(h.requests.filter(r => r.url.endsWith('/answer')).length, 1)
  assert(h.requests.every(r => r.json.context.now === h.requests[0].json.context.now))
  assert(h.requests.every(r => r.json.context.evidenceVersion === 2))
  assert.match(h.requests[3].json.messages.at(-1).content, /预算/)
})

test('six local queries end acquisition without a seventh tool call', async () => {
  const batch = (start, count) => ({ content: '', toolCalls: Array.from({ length: count }, (_, i) => ({
    ...call, id: `unique-${start+i}`, arguments: { ...scope, limit: start+i },
  })) })
  const h = harness({ replies: [batch(1,4),batch(5,2)] }), pending = h.ask()
  await until(() => h.requests.length === 3)
  h.send(frame({ type: 'delta', delta: '预算内回答。' }) + frame({ type: 'done' }))
  await pending
  assert.equal(h.invokes.length, 6)
  assert.equal(h.requests.filter(r => r.url.endsWith('/answer')).length, 1)
})
