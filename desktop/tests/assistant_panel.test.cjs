const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

function load(relative, overrides = {}) {
  const filename = path.resolve(__dirname, '../src', relative);
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText;
  vm.runInNewContext(source, { exports, Date, Number, Set, Map, URL, console,
    AbortController, AbortSignal, TextEncoder, TextDecoder, setTimeout, clearTimeout, fetch: overrides.fetch,
    window: overrides.window, CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    require: id => overrides[id] ?? (id === '../../services/assistantScope' ? load('services/assistantScope.ts')
      : id === './AssistantMarkdown' ? { AssistantMarkdown: () => null }
        : id === '../../services/assistantPresentation' ? load('services/assistantPresentation.ts')
        : id === './AssistantEvidenceSources' ? load('components/assistant/AssistantEvidenceSources.tsx')
        : id === './AssistantMessageParts' ? { AssistantAnalysisTimeline: () => null, AssistantAvatar: () => null,
          assistantToolStepLabel: tool => tool } : require(id)),
  }, { filename });
  return exports;
}

test('real result component renders tool-owned numbers, coverage warning and evidence actions', () => {
  const { AssistantResult } = load('components/assistant/AssistantResult.tsx');
  const result = { tool: 'get_warmup_summary', scope: { startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00' },
    generatedAt: '', data: { runs: { total: 3, completed: 2, failed: 0, skipped: 0, unfinished: 1 }, accounts: 2,
      actions: { videos: 17, likes: 4, follows: 1, comments: 2 } },
    coverage: { truncated: true, warnings: ['历史任务关联信息缺失'] },
    evidence: [{ id: 'run:abc', kind: 'run', label: '账号A执行', runId: 'abc' }] };
  const html = renderToStaticMarkup(React.createElement(AssistantResult, { results: [result], onEvidence() {} }));
  assert.match(html, /17/); assert.match(html, /普通养号已完成/);
  assert.match(html, /历史任务关联信息缺失/); assert.match(html, /查看依据/); assert.doesNotMatch(html, /账号A执行/);
  assert.match(html, /证据不完整/); assert.doesNotMatch(html, /任务全部成功/);
});

test('empty results stay empty and evidence buttons invoke the exact reference', () => {
  const { AssistantResult, EvidenceButton } = load('components/assistant/AssistantResult.tsx');
  assert.equal(renderToStaticMarkup(React.createElement(AssistantResult, { results: [], onEvidence() {} })), '');
  const evidence = { id: 'log:one:12', kind: 'log', label: '连接超时', offset: 12, generation: 'one' };
  let received; const element = EvidenceButton({ evidence, onEvidence: value => { received = value; } });
  element.props.onClick(); assert.equal(received, evidence);
});

test('evidence navigation carries identity and scope without starting any task', () => {
  const events = [], window = { location: { hash: '' }, dispatchEvent: event => events.push(event) };
  const n = load('services/assistantNavigation.ts', { window });
  const evidence = { id: 'log:one:12', kind: 'log', label: '连接超时', accountId: 'account-a',
    startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00', file: 'sessions.log', generation: 'one', offset: 12 };
  n.openAssistantEvidence(evidence);
  assert.equal(window.location.hash, 'sessions');
  assert.equal(events[0].detail.evidence, evidence);
  assert.equal(n.consumeAssistantNavigation('sessions').evidence, evidence);
  assert.equal(n.consumeAssistantNavigation('sessions'), undefined);
  assert.throws(() => n.openAssistantEvidence({ ...evidence, file: '../../secret' }), /无效/);
});

test('launcher renders only for TikTok technicians and loading stays lazy', () => {
  const make = role => load('components/assistant/AssistantLauncher.tsx', {
    '../../app/DesktopAuthContext': { useDesktopAuth: () => ({ session: { userRole: role, userId: '7' } }) },
    '../../services/assistantNavigation': { ASSISTANT_OPEN_EVENT: 'open', clearAssistantNavigation() {} },
    './AssistantDrawerShell': { AssistantDrawerShell() {} },
    './assistant.css': {},
  }).AssistantLauncher;
  assert.equal(renderToStaticMarkup(React.createElement(make(2), { platform: 'tiktok' })), '');
  assert.equal(renderToStaticMarkup(React.createElement(make(1), { platform: 'whatsapp' })), '');
  const html = renderToStaticMarkup(React.createElement(make(1), { platform: 'tiktok' }));
  assert.match(html, /运营助手/); assert.doesNotMatch(html, /正在加载|查询范围/);
});

test('invalid query summary never renders manufactured zero metrics', () => {
  const { AssistantResult } = load('components/assistant/AssistantResult.tsx');
  const html = renderToStaticMarkup(React.createElement(AssistantResult, { results: [{
    tool: 'get_warmup_summary', scope: { startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00' },
    data: {}, evidence: [], coverage: { truncated: false, warnings: [] },
  }], onEvidence() {} }));
  assert.match(html, /统计结果不完整/); assert.doesNotMatch(html, /<dd/);
});

test('page scope defaults to all history, preserves explicit filters and permits long ranges', () => {
  const dayjs = require('dayjs');
  const p = load('components/assistant/AssistantPageTools.tsx', {
    '@tauri-apps/api/core': {}, '../../app/DesktopAuthContext': {}, '../../app/PlatformContext': {},
    '../../services/assistantNavigation': {},
  });
  const now = dayjs('2026-11-30T12:00:00');
  const stale = [dayjs('2026-11-01T00:00:00'), dayjs('2026-11-02T00:00:00')];
  const today = p.resolveAssistantPageScope({ scope: 'today', timeRange: stale }, now);
  assert.equal(today.scope.startTs, '2026-11-30T00:00:00.000');
  assert.equal(p.resolveAssistantPageScope({ scope: 'custom', timeRange: stale }, now).scope.startTs, '2026-11-01T00:00:00.000');
  assert.equal(p.resolveAssistantPageScope({}, now).invalid, false);
  assert.deepEqual(Object.keys(p.resolveAssistantPageScope({}, now).scope), []);
  assert.deepEqual(Object.keys(p.resolveAssistantPageScope({ scope: 'all', timeRange: stale }, now).scope), []);
  const long = p.resolveAssistantPageScope({ scope: 'recent_days', days: 90 }, now);
  assert.equal(long.invalid, false); assert.equal(long.scope.startTs, now.subtract(90, 'day').format('YYYY-MM-DDTHH:mm:ss.SSS'));
});

test('all-history result cards render without invented dates or a horizon cutoff', () => {
  const { AssistantResult } = load('components/assistant/AssistantResult.tsx');
  const html = renderToStaticMarkup(React.createElement(AssistantResult, { results: [{
    tool: 'get_warmup_summary', scope: {}, generatedAt: '', data: { accounts: 1,
      runs: { total: 1, completed: 1, failed: 0, skipped: 0, unfinished: 0 },
      actions: { videos: 10, likes: 2, follows: 0, comments: 0 } },
    evidence: [], coverage: { truncated: false, warnings: [] },
  }], onEvidence() {} }));
  assert.match(html, /全部可用历史/); assert.doesNotMatch(html, /Invalid Date|31天|最近24小时/);
});

test('assistant data scope has no date picker and can clear explicit page context', () => {
  const api = load('components/assistant/OperatingAssistant.tsx', {
    '../../app/DesktopAuthContext': {}, '../../services/assistantController': {}, '../../services/assistantNavigation': {},
    './AssistantResult': {}, './AssistantDrawerShell': {},
  });
  const html = renderToStaticMarkup(React.createElement(api.AssistantDataScope, { scope: {}, disabled: false, onClear() {} }));
  assert.match(html, /全部可用历史/); assert.doesNotMatch(html, /<input|查询全部数据|31天|最近24小时/);
  let cleared = false; const component = api.AssistantDataScope({ scope: { accountId: 'a' }, disabled: false, onClear: () => { cleared = true; } });
  const context = component.props.children[1]; context.props.children[1].props.onClick(); assert.equal(cleared, true);
});

test('keyword playback skips show the reason and measured time without rewriting raw evidence', () => {
  const { keywordSkipDetail } = load('platforms/tiktok/pages/KeywordReport.tsx', { '../../../services/api': {} });
  const entry = { keyword: 'Accommodation', video_id: '7723620287157161249', reason: 'playback_blocked',
    watched_seconds: 0, target_seconds: 8, visible_players: 2, resume_attempted: true };
  const text = keywordSkipDetail(JSON.stringify(entry));
  assert.match(text, /Accommodation.*浏览器阻止播放.*7723620287157161249.*0 \/ 8 秒.*2 个.*已尝试/);
  assert.match(keywordSkipDetail(JSON.stringify({ ...entry, reason: 'playback_unconfirmed' })), /未确认播放/);
  assert.equal(keywordSkipDetail('legacy log'), 'legacy log');
});

test('keyword report counts distinct runs and preserves independent word totals', () => {
  const { summarizeKeywords } = load('platforms/tiktok/pages/KeywordReport.tsx', { '../../../services/api': {} });
  const base = { accountId: 'a', groupId: 'g', groupName: 'Skin', runId: 'r1', keyword: 'care',
    status: 'ok', videos: 2, duplicates: 0, likes: 1, follows: 0, comments: 1 };
  const rows = [base, { ...base, keyword: 'face wash', videos: 1, duplicates: 1 },
    { ...base, accountId: 'b', runId: 'r2', status: 'error' }];
  const [first, second] = summarizeKeywords(rows, 'account');
  assert.equal(first.runs, 1);
  assert.equal(first.videos, 3);
  assert.equal(second.failed, 1);
  const [group] = summarizeKeywords(rows, 'group');
  assert.equal(group.runs, 2);
  assert.equal(group.videos, 5);
  assert.equal(group.duplicates, 1);
  const words = summarizeKeywords(rows, 'word');
  assert.equal(words[0].runs, 2);
  assert.equal(words[1].runs, 1);
});

test('pending evidence navigation wins the real page initial fetch race', async () => {
  const effects = [], states = [], calls = [], listeners = new Map();
  const hooks = { ...React, useState(initial) {
    const index = states.length; states.push(typeof initial === 'function' ? initial() : initial);
    return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value; }];
  }, useRef: value => ({ current: value }), useMemo: action => action(), useEffect: action => effects.push(action) };
  const window = { location: { hash: '' }, dispatchEvent: event => listeners.get(event.type)?.(event),
    addEventListener: (name, callback) => listeners.set(name, callback), removeEventListener: name => listeners.delete(name) };
  const nav = load('services/assistantNavigation.ts', { window });
  const tools = load('components/assistant/AssistantPageTools.tsx', { window, react: hooks,
    '@tauri-apps/api/core': {}, '../../app/DesktopAuthContext': {}, '../../app/PlatformContext': {},
    '../../services/assistantNavigation': nav,
  });
  const api = { loadConfig: async () => ({ accounts: [] }), getSqliteStatus: async () => ({ exists: true }),
    queryActionLogs: async filter => { calls.push(filter); return [{ id: filter.accountId ? 1 : 2, platform: 'tiktok', accountId: filter.accountId ?? 'baseline' }]; },
    queryKeywordRuns: async () => [], queryFypVideoViews: async () => [], queryTargetEngagements: async () => [], queryTargetFollows: async () => [] };
  const page = load('platforms/tiktok/pages/ExecutionRecordPage.tsx', { window, react: hooks,
    './KeywordReport': load('platforms/tiktok/pages/KeywordReport.tsx', { react: hooks, '../../../services/api': api }),
    '../../../app/PlatformContext': { usePlatformContext: () => ({ currentPlatform: 'tiktok', currentPlatformDefinition: { localeName: 'TikTok' } }) },
    '../../../components/PageHeader': { PageHeader: () => null }, '../../../components/assistant/AssistantPageTools': tools,
    '../../../services/api': api, '../..': { getPlatformLabel: value => value },
  });
  nav.openAssistantEvidence({ id: 'record:1', kind: 'record', label: '账号A', accountId: 'account-a', recordId: 1,
    startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00' });
  page.ExecutionRecordPage(); effects.forEach(action => action());
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal(calls.length, 2); assert.equal(calls.at(-1).accountId, 'account-a');
  const rows = states.find(value => Array.isArray(value) && value[0]?.id);
  assert.equal(rows[0].accountId, 'account-a');
});

test('desktop real HTTP serializer and tool loop satisfy the server real DTO on both turns', async () => {
  const dto = load('../../../h-sector/shared/types/api/desktop-assistant.dto.ts', {
    zod: require('../../../h-sector/node_modules/zod'),
  });
  const types = load('services/assistantTypes.ts');
  for (const scope of [{ startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00' }, {},
    { startTs: '2026-01-01T00:00:00', endTs: '2026-11-30T10:00:00' }]) {
  const requests = [];
  const api = load('services/assistantApi.ts', { './desktopApi': { getDeviceFingerprint: () => 'fixture-device' }, './assistantTypes': types,
    fetch: async (_url, options) => {
      const body = JSON.parse(options.body); requests.push(dto.DesktopAssistantTurnRequestSchema.parse(body));
      const data = requests.length === 1 ? { content: '', toolCalls: [{ id: 'functions.get_warmup_summary:0', name: 'get_warmup_summary', arguments: scope }] }
        : { content: '已依据执行记录完成查询。', toolCalls: [] };
      return new Response(JSON.stringify({ success: true, data }), { status: 200 });
    } });
  const controller = load('services/assistantController.ts', { './assistantApi': api, './assistantTypes': types,
    '@tauri-apps/api/core': { invoke: async (command, { request }) => {
      assert.equal(command, 'query_assistant'); assert.equal(request.name, 'get_warmup_summary');
      assert.deepEqual(Object.keys(request.args).sort(), Object.keys(scope).sort());
      return { tool: request.name, scope, generatedAt: new Date().toISOString(), data: {
        runs: { total: 1, completed: 1, failed: 0, skipped: 0, unfinished: 0 }, accounts: 1,
        actions: { videos: 5, likes: 1, follows: 0, comments: 0 },
      }, evidence: [], coverage: { truncated: false, warnings: [] } };
    } } });
  const answer = await controller.askAssistant({ session: { userRole: 1, accessToken: 'fixture-token' },
    apiBaseUrl: 'https://sector.example/api/desktop', scope, question: '最近一天的普通养号任务怎么样？' });
  assert.equal(requests.length, 2); assert.match(answer.answer, /执行记录/);
  assert.equal(requests[1].messages.at(-1).toolCallId, 'functions.get_warmup_summary:0');
  }
});

test('real client staged requests satisfy both server DTOs and render data before the final done event', async () => {
  const dto = load('../../../h-sector/shared/types/api/desktop-assistant.dto.ts', { zod: require('../../../h-sector/node_modules/zod') });
  const types = load('services/assistantTypes.ts'), order = []; let planner = 0, stream;
  const api = load('services/assistantApi.ts', { './desktopApi': { getDeviceFingerprint: () => 'fixture-device' }, './assistantTypes': types,
    fetch: async (url, options) => {
      const body = JSON.parse(options.body);
      if (url.endsWith('/answer')) {
        dto.DesktopAssistantAnswerRequestSchema.parse(body); assert.equal(body.analysisOnly, undefined);
        return new Response(new ReadableStream({ start(controller) { stream = controller; controller.enqueue(new TextEncoder().encode('data: {"type":"delta","delta":"首段已到达"}\n\n')); } }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      dto.DesktopAssistantTurnRequestSchema.parse(body); assert.equal(body.analysisOnly, true); planner++;
      const data = planner === 1 ? { content: '', toolCalls: [{ id: 'query:1', name: 'get_warmup_summary', arguments: {} }] } : { content: '分析已完成', toolCalls: [] };
      return new Response(JSON.stringify({ success: true, data }));
    } });
  const controller = load('services/assistantController.ts', { './assistantApi': api, './assistantTypes': types,
    '@tauri-apps/api/core': { invoke: async () => { order.push('tool'); return { tool: 'get_warmup_summary', scope: {}, generatedAt: '', data: {}, evidence: [], coverage: { truncated: false, warnings: [] } }; } } });
  let complete = false;
  const pending = controller.askAssistant({ session: { userRole: 1, accessToken: 'fixture' }, apiBaseUrl: 'https://fixture.example/api/desktop',
    scope: {}, question: '整体怎么样？', onAnswerStart: () => order.push('ready'), onAnswerDelta: delta => { order.push(delta); } }).then(answer => { complete = true; return answer; });
  await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal(complete, false); assert.deepEqual(order, ['tool', 'ready', '首段已到达']);
  stream.enqueue(new TextEncoder().encode('data: {"type":"done"}\n\n')); stream.close();
  const answer = await pending; assert.equal(answer.answer, '首段已到达'); assert.equal(answer.history.at(-1).content, '首段已到达');
});
