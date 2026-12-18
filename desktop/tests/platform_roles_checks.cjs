const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, dependencies) {
  const filename = path.resolve(__dirname, '../src', file);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText, { exports, ...dependencies.globals, require: id => {
    if (id in dependencies) return dependencies[id];
    throw new Error(`Unexpected dependency: ${id}`);
  } });
  return exports;
}

const permissions = load('app/routePermissions.ts', {});
const platforms = ['tiktok', 'whatsapp', 'instagram', 'douyin'].map(id => ({
  id, localeName: id, status: ['tiktok', 'whatsapp'].includes(id) ? 'supported' : 'reserved',
}));
assert.deepEqual(Array.from(permissions.filterPlatformsByRole(platforms, 2), p => p.id), ['tiktok']);
assert.deepEqual(Array.from(permissions.filterPlatformsByRole(platforms, 1), p => p.id), platforms.map(p => p.id));
for (const key of ['whatsapp-settings', 'whatsapp-experience', 'whatsapp-diagnostics']) {
  assert.equal(permissions.canAccessRoute(key, 2), false);
  assert.equal(permissions.canAccessRoute(key, 1), true);
}

// Execute the real provider and selector with hooks, storage and widgets as boundaries.
function harness(saved, role) {
  const states = [], pending = [];
  const auth = { session: { userRole: role } };
  const storage = new Map([['account-matrix-current-platform', saved]]);
  let cursor = 0, context;
  const react = {
    createContext: () => ({ Provider: 'Provider' }),
    useState(initial) {
      const i = cursor++;
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial;
      return [states[i], value => { states[i] = value; }];
    },
    useEffect: fn => pending.push(fn), useMemo: fn => fn(), useCallback: fn => fn,
  };
  const jsx = (type, props) => ({ type, props });
  const dependencies = {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx },
    globals: { window: { localStorage: {
      getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
    } } },
    '../platforms': { PLATFORMS: platforms, getPlatformDefinition: id => platforms.find(p => p.id === id) ?? platforms[0] },
    './DesktopAuthContext': { useDesktopAuth: () => auth },
    './routePermissions': permissions, '../app/routePermissions': permissions,
    '../app/PlatformContext': { usePlatformContext: () => context },
    antd: { Button: 'Button', Select: 'Select', Space: 'Space', Typography: { Text: 'Text' } },
    'lucide-react': { Settings2: 'Settings2' },
  };
  const { PlatformProvider } = load('app/PlatformContext.tsx', dependencies);
  const { PlatformSelector } = load('components/PlatformSelector.tsx', dependencies);
  return {
    auth, storage,
    render(runEffects = true) {
      cursor = 0; pending.length = 0;
      context = PlatformProvider({ children: null }).props.value;
      if (runEffects) this.flushEffects();
      return context;
    },
    flushEffects() { for (const fn of pending.splice(0)) fn(); },
    selector() {
      const tree = PlatformSelector({ userRole: permissions.normalizeDesktopUserRole(auth.session.userRole), canOpenSettings: false });
      return tree.props.children.find(n => n?.type === 'Select').props;
    },
  };
}

for (const role of [2, undefined, 0]) {
  for (const saved of ['whatsapp', 'instagram', 'douyin', 'invalid', null]) {
    const h = harness(saved, role);
    const ctx = h.render(false);
    assert.equal(ctx.currentPlatform, 'tiktok', 'first render must never expose a cached hidden platform');
    assert.equal(ctx.currentPlatformDefinition.id, 'tiktok');
    const selector = h.selector();
    assert.deepEqual(Array.from(selector.options, p => p.value), ['tiktok']);
    h.flushEffects();
    assert.equal(h.storage.get('account-matrix-current-platform'), 'tiktok');
    ctx.setCurrentPlatform('whatsapp');
    assert.equal(h.render().currentPlatform, 'tiktok', 'programmatic switches must respect the role');
  }
}

const h = harness('whatsapp', 1);
assert.equal(h.render().currentPlatform, 'whatsapp');
assert.equal(h.selector().options.length, 4);
h.selector().onChange('instagram');
assert.equal(h.render().currentPlatform, 'instagram');
h.auth.session.userRole = 2;
assert.equal(h.render(false).currentPlatform, 'tiktok', 'role downgrade applies before effects');
h.flushEffects();
assert.equal(h.storage.get('account-matrix-current-platform'), 'tiktok');
h.auth.session.userRole = 1;
assert.equal(h.render().currentPlatform, 'tiktok', 'hidden cached selection was cleared');
h.selector().onChange('whatsapp');
assert.equal(h.render().currentPlatform, 'whatsapp');
console.log('platform role checks PASS (permissions, selector, cached state, switching, role changes)');
