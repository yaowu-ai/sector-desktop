const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const file = path.join(__dirname, '../src/platforms/tiktok/pages/ProfileStatsPage.tsx');
const source = fs.readFileSync(file, 'utf8');
const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const functions = new Set(['buildAccountCoverageBars', 'hasPositiveCount', 'hasCommentLikeEvidence', 'formatTotalProfileReposts']);
const declarations = ast.statements.filter(node =>
  (ts.isFunctionDeclaration(node) && functions.has(node.name?.text)) ||
  (ts.isVariableStatement(node) && node.declarationList.declarations.some(d => d.name.getText(ast) === 'ACCOUNT_COVERAGE_DIMENSIONS')),
);
assert.equal(declarations.length, 5, 'execute the real production coverage and total presentation');
const code = ts.transpileModule(declarations.map(node => node.getText(ast)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2020 },
}).outputText;

function repostAccounts(snapshots) {
  return vm.runInNewContext(code + '\nbuildAccountCoverageBars(rows).find(bar => bar.key === "reposts").accounts', {
    rows: snapshots.map(snapshot => ({ snapshot })),
  });
}

assert.equal(repostAccounts([{ reposts: 3000, repostsComplete: true }]), 1);
assert.equal(repostAccounts([{ repostsLoaded: 20, repostsComplete: false }]), 1);
assert.equal(repostAccounts([
  { reposts: 3000, repostsComplete: true },
  { repostsLoaded: 20, repostsComplete: false },
  { reposts: 0, repostsLoaded: 0, repostsComplete: true },
  { repostsLoaded: 0, repostsComplete: false },
  {}, null,
]), 2, 'count accounts with observed reposts, never sum video quantities');
assert.equal(repostAccounts([]), 0);
function repostTotal(summary) {
  return vm.runInNewContext(code + '\nformatTotalProfileReposts(summary)', { summary });
}
assert.equal(repostTotal({totalReposts: 35, repostsObservedAccountCount: 2, repostsIncompleteAccountCount: 0}), 35);
assert.equal(repostTotal({totalReposts: 20, repostsObservedAccountCount: 1, repostsIncompleteAccountCount: 2}), '≥ 20');
assert.equal(repostTotal({totalReposts: 0, repostsObservedAccountCount: 1, repostsIncompleteAccountCount: 0}), 0);
assert.equal(repostTotal({totalReposts: 0, repostsObservedAccountCount: 0, repostsIncompleteAccountCount: 2}), '—');
assert.equal(repostTotal({}), '—', 'old runtime summaries must not invent zero');
console.log('Profile Reposts account coverage checks passed');
