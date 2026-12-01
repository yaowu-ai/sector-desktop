const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');

function load(file, overrides = {}, globals = {}) {
  const filename = path.resolve(__dirname, '../src/components/assistant', file);
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText, { exports, ...globals, require: name => overrides[name] ?? require(name) }, { filename });
  return exports;
}

function panel(open) {
  const effects = [], mutations = [];
  const shell = function DrawerShell() {};
  const react = { ...React, useState: value => [typeof value === 'function' ? value() : value, () => {}],
    useRef: value => ({ current: value }), useCallback: callback => callback, useEffect: effect => effects.push(effect) };
  const module = load('OperatingAssistant.tsx', { react,
    '../../app/DesktopAuthContext': { useDesktopAuth: () => ({ session: { userRole: 1, userId: 'fixture' } }) },
    '../../services/assistantController': { createDefaultAssistantScope: () => ({ startTs: '2026-11-29T10:00:00', endTs: '2026-11-30T10:00:00' }) },
    '../../services/assistantNavigation': {}, './AssistantResult': { AssistantResult() {} },
    './AssistantMessageParts': { AssistantAnalysisTimeline: () => null, AssistantAvatar: () => null, assistantToolStepLabel: tool => tool },
    './AssistantMarkdown': { AssistantMarkdown() {} },
    '../../services/assistantScope': load('../../services/assistantScope.ts'),
    '../../services/assistantPresentation': load('../../services/assistantPresentation.ts'),
    './AssistantDrawerShell': { AssistantDrawerShell: shell },
  }, { document: { body: { classList: { toggle: (...args) => mutations.push(args), remove: (...args) => mutations.push(args) } } } });
  return { root: module.default({ open, onClose() {} }), shell, effects, mutations };
}

if (process.argv.includes('--probe-only')) {
  const p = panel(true); p.effects.forEach(effect => effect());
  console.log(JSON.stringify({ root: typeof p.root.type === 'string' ? p.root.type : p.root.type.name, pageClassMutations: p.mutations }));
} else {
  test('assistant renders through the right drawer shell rather than a fixed header child', () => {
    const p = panel(true); assert.equal(p.root.type, p.shell);
    assert.equal(p.root.props.open, true); assert(p.root.props.footer);
  });
  test('closed assistant retains its drawer owner and never reserves main-page space', () => {
    const p = panel(false); assert(p.root); assert.equal(p.root.props.open, false);
    p.effects.forEach(effect => effect()); assert.equal(p.mutations.length, 0);
  });
  test('drawer portals to document body and uses independent flex body/footer slots', () => {
    const body = {}, Drawer = function Drawer() {};
    const { AssistantDrawerShell } = load('AssistantDrawerShell.tsx', { antd: { Drawer, Button: 'button', Space: 'span' } }, { document: { body } });
    let closed = 0; const footer = React.createElement('footer', null, 'composer');
    const root = AssistantDrawerShell({ open: true, onClose: () => closed++, footer, children: 'chat' });
    assert.equal(root.type, Drawer); assert.equal(root.props.placement, 'right'); assert.equal(root.props.getContainer(), body);
    assert.equal(root.props.push, false); assert.equal(root.props.mask, false); assert.equal(root.props.destroyOnHidden, false);
    assert.equal(root.props.styles.body.display, 'flex'); assert.equal(root.props.styles.body.minHeight, 0);
    assert.equal(root.props.footer, footer); root.props.onClose(); assert.equal(closed, 1);
  });
  test('lazy loading and render errors use the same body drawer owner', () => {
    const shell = function DrawerShell() {}, states = [true, true, undefined];
    const { AssistantLauncher } = load('AssistantLauncher.tsx', {
      react: { ...React, useState: () => [states.shift(), () => {}], useEffect() {} },
      '../../app/DesktopAuthContext': { useDesktopAuth: () => ({ session: { userRole: 1, userId: 'fixture' } }) },
      '../../services/assistantNavigation': {}, './AssistantDrawerShell': { AssistantDrawerShell: shell }, './assistant.css': {},
    });
    const root = AssistantLauncher({ platform: 'tiktok' });
    const boundary = root.props.children[1];
    assert.equal(boundary.props.children.props.fallback.type, shell);
    const instance = new boundary.type(boundary.props); instance.state = { failed: true };
    assert.equal(instance.render().type, shell);
  });
}
