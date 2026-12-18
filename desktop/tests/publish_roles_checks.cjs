const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Run the actual page's hooks and events, replacing widgets and external I/O.
function harness(role) {
  const states = [], effects = [], refs = [], requests = [], confirmations = [];
  const auth = { session: { userId: 'u1', userRole: role } };
  let cursor = 0, tree;
  const react = {
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], value => { states[i] = value; }];
    },
    useRef(initial) { return refs[cursor++] ??= { current: initial }; },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!effects[i] || deps.some((v, j) => v !== effects[i].deps[j])) {
        effects[i]?.cleanup?.();
        effects[i] = { fn, deps, pending: true };
      }
    },
  };
  const jsx = (type, props) => ({ type, props });
  const widgets = new Proxy({
    Form: { Item: 'Form.Item' }, Input: { TextArea: 'TextArea' },
    Descriptions: { Item: 'Descriptions.Item' }, Typography: { Text: 'Text' },
    Modal: { confirm: options => confirmations.push(options) },
    message: { error() {}, success() {} },
  }, { get: (obj, key) => obj[key] ?? String(key) });
  const deps = {
    react, antd: widgets, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'lucide-react': { FileText: 'FileText', FolderOpen: 'FolderOpen', Play: 'Play' },
    '../../../app/DesktopAuthContext': { useDesktopAuth: () => auth },
    '../../../app/PlatformContext': { usePlatformContext: () => ({ currentPlatform: 'tiktok' }) },
    '../../../app/routePermissions': { DESKTOP_USER_ROLES: { technician: 1, customer: 2 } },
    '../../../hooks/usePublishingRun': { usePublishingRun: () => ({ busy: false }) },
    '../../../services/api': {
      loadConfig: async () => ({ accounts: [
        { id: 'a', platform: 'tiktok', enabled: true },
        { id: 'b', platform: 'tiktok', enabled: true },
        { id: 'disabled', platform: 'tiktok', enabled: false },
      ] }),
      selectPublishVideo: async () => ({ path: 'D:/video.mp4', sizeBytes: 100, fileName: 'video.mp4' }),
      runTikTokPublish: async request => { requests.push(request); return { batchId: 'batch' }; },
    },
  };
  function load(relative) {
    const filename = path.resolve(__dirname, '../src', relative);
    const exports = {};
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
    }).outputText, {
      exports, crypto: { randomUUID: () => 'r1' }, window: { __TAURI_INTERNALS__: {} },
      require: id => deps[id] ?? (id === '../../../services/publishing'
        ? load('services/publishing.ts') : new Proxy({}, { get: (_, key) => String(key) })),
    });
    return exports;
  }
  const { PublishPage } = load('platforms/tiktok/pages/PublishPage.tsx');
  function nodes(node) {
    if (!node || typeof node !== 'object') return [];
    if (Array.isArray(node)) return node.flatMap(nodes);
    return [...(node.type ? [node] : []), ...nodes(node.props?.children)];
  }
  return {
    auth, requests, confirmations,
    render() {
      cursor = 0; tree = PublishPage();
      for (const e of effects) if (e?.pending) { e.pending = false; e.cleanup = e.fn(); }
      return tree;
    },
    field(label) { return nodes(tree).find(n => n.props?.['aria-label'] === label); },
    button(label) { return nodes(tree).find(n => n.type === 'Button' && n.props.children === label); },
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  for (const role of [2, undefined]) {
    const h = harness(role);
    h.render(); await flush(); h.render();
    assert.equal(h.field('账号执行范围'), undefined);
    assert.equal(h.field('选择执行账号').props.mode, undefined);
    assert.equal(h.field('选择执行账号').props.value, undefined);
    assert.equal(h.field('选择执行账号').props.options.length, 2);
    await h.button('选择本地视频').props.onClick(); await flush(); h.render();
    assert.equal(h.button('开始发布').props.disabled, true);
    h.field('选择执行账号').props.onChange('b'); h.render();
    assert.equal(h.button('开始发布').props.disabled, false);
    h.button('开始发布').props.onClick();
    await h.confirmations.at(-1).onOk();
    assert.equal(h.requests[0].mode, 'single');
    assert.deepEqual(Array.from(h.requests[0].accountIds), ['b']);
    // Another account can be selected on a subsequent publication.
    h.render(); h.field('选择执行账号').props.onChange('a'); h.render();
    h.button('开始发布').props.onClick(); await h.confirmations.at(-1).onOk();
    assert.deepEqual(Array.from(h.requests[1].accountIds), ['a']);
  }
  const h = harness(1);
  h.render(); await flush(); h.render();
  assert.equal(h.field('账号执行范围').props.value, 'all');
  assert.equal(h.field('账号执行范围').props.options.length, 3);
  await h.button('选择本地视频').props.onClick(); await flush(); h.render();
  h.button('开始发布').props.onClick(); await h.confirmations.at(-1).onOk();
  assert.equal(h.requests[0].mode, 'all');
  h.render(); h.field('账号执行范围').props.onChange('selected'); h.render();
  assert.equal(h.field('选择执行账号').props.mode, 'multiple');
  h.field('选择执行账号').props.onChange(['a', 'b']); h.render();
  h.button('开始发布').props.onClick(); await h.confirmations.at(-1).onOk();
  assert.deepEqual(Array.from(h.requests[1].accountIds), ['a', 'b']);
  h.auth.session.userRole = 2; h.render(); h.render();
  assert.equal(h.field('账号执行范围'), undefined);
  assert.equal(h.field('选择执行账号').props.value, undefined);
  assert.equal(h.button('开始发布').props.disabled, true);
  console.log('publish role checks PASS (page rendering, selection, submission, role change)');
})().catch(error => { console.error(error); process.exitCode = 1; });
