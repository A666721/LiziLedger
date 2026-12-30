#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, '栗子记账.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  .map(m => m[2]);
const appScript = scripts.find(s => s.includes("const APP_VERSION = '"));
assert(appScript, 'Main application script block not found');

function extractFunction(source, name) {
  const start = source.search(new RegExp('function\\s+' + name + '\\s*\\('));
  assert(start >= 0, `Function ${name} not found`);
  let depth = 0;
  let started = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') {
      depth++;
      started = true;
    } else if (source[i] === '}') {
      depth--;
      if (started && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed function ${name}`);
}

function extractConst(source, name) {
  const line = source.split('\n').find(l => l.trim().startsWith('const ' + name + ' ='));
  assert(line, `Constant ${name} not found`);
  return line.trim();
}

const sandbox = {};
vm.createContext(sandbox);
vm.runInContext([
  extractConst(appScript, 'SAFE_ID_RE'),
  extractConst(appScript, 'pad'),
  extractFunction(appScript, 'cellStr'),
  extractFunction(appScript, 'money'),
  extractFunction(appScript, 'parseAmountCell'),
  extractFunction(appScript, 'isValidImportDate'),
  extractFunction(appScript, 'cleanImportText'),
  extractFunction(appScript, 'normImportId'),
].join('\n'), sandbox);

// 金额解析：正负号、括号负数、货币符号/千分位/单位与非法输入
assert.deepStrictEqual(JSON.parse(JSON.stringify(sandbox.parseAmountCell('¥1,234.56'))), { cents: 123456, neg: false });
assert.deepStrictEqual(JSON.parse(JSON.stringify(sandbox.parseAmountCell('(12.30)'))), { cents: 1230, neg: true });
assert.deepStrictEqual(JSON.parse(JSON.stringify(sandbox.parseAmountCell('-8.9元'))), { cents: 890, neg: true });
assert.strictEqual(sandbox.parseAmountCell('abc'), null);
assert.strictEqual(sandbox.parseAmountCell(''), null);

// 金额格式化（以分为单位）
assert.strictEqual(sandbox.money(123456), '1,234.56');
assert.strictEqual(sandbox.money(-50), '0.50');

// 导入日期校验
assert.strictEqual(sandbox.isValidImportDate('2024-02-29'), true);
assert.strictEqual(sandbox.isValidImportDate('2023-02-29'), false);
assert.strictEqual(sandbox.isValidImportDate('2026-13-01'), false);
assert.strictEqual(sandbox.isValidImportDate('2026-1-1'), false);

// 导入文本清理与记录 ID 校验
assert.strictEqual(sandbox.cleanImportText('  a\u0000b\t c  ', 20, true), 'ab c');
assert.strictEqual(sandbox.cleanImportText('abcdef', 3, true), 'abc');
assert.strictEqual(sandbox.normImportId('abc_123-X'), 'abc_123-X');
assert.strictEqual(sandbox.normImportId('__proto__'), '');
assert.strictEqual(sandbox.normImportId('has space'), '');
assert.strictEqual(sandbox.normImportId(null), '');

// AA 分账与结算算法（纯函数，用最小沙箱执行）
const aaPad = n => String(n).padStart(2, '0');
const aaSandbox = { state: { records: [], meta: { members: [{ id: 'me', name: '我', isMe: true }], settlements: [] } } };
Object.assign(aaSandbox, {
  money: sandbox.money,
  isValidImportDate: sandbox.isValidImportDate,
  pad: aaPad,
  ymd: d => d.getFullYear() + '-' + aaPad(d.getMonth() + 1) + '-' + aaPad(d.getDate()),
  parseYmd: s => { const a = String(s).split('-').map(Number); return new Date(a[0], (a[1] || 1) - 1, a[2] || 1); },
  addDays: (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; },
  cleanImportText: sandbox.cleanImportText,
  deepClone: v => JSON.parse(JSON.stringify(v)),
  uid: () => 't' + Math.random().toString(36).slice(2),
  esc: s => String(s == null ? '' : s),
  catById: () => ({ name: '其他' }),
  toast: () => {}, save: () => {}, render: () => {}, renderToolPage: () => {},
  $: () => null, $$: () => []
});
vm.createContext(aaSandbox);
vm.runInContext([
  extractFunction(appScript, 'aaMembers'),
  extractFunction(appScript, 'aaMemberName'),
  extractFunction(appScript, 'aaExactSum'),
  extractFunction(appScript, 'aaSplitAmounts'),
  extractFunction(appScript, 'aaReadAddForm'),
  extractFunction(appScript, 'aaRefreshAddPreview'),
  extractFunction(appScript, 'aaBuildSplitForAdd'),
  extractFunction(appScript, 'aaReadCalcForm'),
  extractFunction(appScript, 'aaPreviewCalc'),
  extractConst(appScript, 'AA_TOOL_STATE').replace('const AA_TOOL_STATE', 'var AA_TOOL_STATE'),
  extractFunction(appScript, 'aaNetBalances'),
  extractFunction(appScript, 'aaSettlePlan'),
  extractFunction(appScript, 'checkInStats')
].join('\n'), aaSandbox);

const plain = v => JSON.parse(JSON.stringify(v));
// 均摊尾差分摊到前几人，保证合计与账单完全一致
assert.deepStrictEqual(plain(aaSandbox.aaSplitAmounts({ amount: 100, split: { participants: ['me', 'a', 'b'] } })), [
  { id: 'me', amount: 34 }, { id: 'a', amount: 33 }, { id: 'b', amount: 33 }
]);
// 按金额校验合计不符时回退均摊
assert.deepStrictEqual(plain(aaSandbox.aaSplitAmounts({ amount: 100, split: { participants: ['me', 'a'], mode: 'exact', exact: { me: 10, a: 10 } } })), [
  { id: 'me', amount: 50 }, { id: 'a', amount: 50 }
]);

// AA exact：只按 participants 求和（非参与人的 exact 不计入），存量不一致仍回退均摊（上一条）
assert.strictEqual(aaSandbox.aaExactSum(['me', 'a'], { me: 6000, a: 3000, ghost: 99900 }), 9000);
assert.strictEqual(aaSandbox.aaExactSum(['me', 'a'], { me: 6000 }), 6000);
assert.strictEqual(aaSandbox.aaExactSum([], { me: 6000 }), 0);
assert.strictEqual(aaSandbox.aaExactSum(['me'], null), 0);
// 记一笔 AA exact 不一致：报错展示真实合计/差额且不保存；一致时 exact 按 participants 过滤
aaSandbox.toasts = [];
aaSandbox.toast = function(msg){ aaSandbox.toasts.push(String(msg)); };
aaSandbox.addState = { amtStr: '100', aaEnabled: true, aa: { payer: 'me', participants: ['me', 'a'], mode: 'exact', exact: {} } };
aaSandbox.exactInputs = [
  { value: '60', dataset: { aaAddExact: 'me' } },
  { value: '30', dataset: { aaAddExact: 'a' } },
  { value: '999', dataset: { aaAddExact: 'ghost' } }
];
aaSandbox.$$ = function(sel){
  if (sel === '[data-aa-add-member]') return [
    { checked: true, dataset: { aaAddMember: 'me' } },
    { checked: true, dataset: { aaAddMember: 'a' } }
  ];
  if (sel === '[data-aa-add-exact]') return aaSandbox.exactInputs;
  return [];
};
assert.strictEqual(aaSandbox.aaBuildSplitForAdd(), null);
assert(aaSandbox.toasts.some(function(t){ return t.includes('合计 ¥90.00') && t.includes('差额 ¥10.00'); }), 'AA exact 报错应展示真实合计与差额: ' + aaSandbox.toasts.join('|'));
const aaPreviewEl = { innerHTML: '' };
aaSandbox.$ = function(sel){ return sel === '#aaAddPreview' ? aaPreviewEl : null; };
aaSandbox.aaRefreshAddPreview();
assert(aaPreviewEl.innerHTML.includes('合计 ¥90.00') && aaPreviewEl.innerHTML.includes('差额 ¥10.00'));
assert.strictEqual(aaPreviewEl.innerHTML.includes('将按均摊'), false, 'AA 预览不应再说将按均摊');
aaSandbox.exactInputs[1].value = '40';
const aaBuilt = plain(aaSandbox.aaBuildSplitForAdd());
assert.deepStrictEqual(aaBuilt, { payer: 'me', participants: ['me', 'a'], mode: 'exact', exact: { me: 6000, a: 4000 } });
// AA 试算 exact 不一致：展示真实合计/差额，不按均摊展示
aaSandbox.AA_TOOL_STATE.mode = 'exact';
aaSandbox.$$ = function(sel){
  if (sel === '[data-aa-calc-member]') return [
    { checked: true, dataset: { aaCalcMember: 'me' } },
    { checked: true, dataset: { aaCalcMember: 'a' } }
  ];
  if (sel === '[data-aa-calc-exact]') return [
    { value: '60', dataset: { aaCalcExact: 'me' } },
    { value: '30', dataset: { aaCalcExact: 'a' } },
    { value: '999', dataset: { aaCalcExact: 'ghost' } }
  ];
  return [];
};
const aaCalcEl = { innerHTML: '' };
aaSandbox.$ = function(sel){
  if (sel === '#aaCalcPreview') return aaCalcEl;
  if (sel === '#aaCalcAmt') return { value: '100' };
  if (sel === '#aaCalcMode') return { value: 'exact' };
  if (sel === '#aaCalcPayer') return { value: 'me' };
  return null;
};
aaSandbox.aaPreviewCalc();
assert(aaCalcEl.innerHTML.includes('合计 ¥90.00') && aaCalcEl.innerHTML.includes('差额 ¥10.00'));
assert.strictEqual(aaCalcEl.innerHTML.includes('按均摊'), false);

// 三人 AA 午餐 90 元 + 小明 AA 打车 20 元 → 最少转账方案
aaSandbox.state.meta.members = [
  { id: 'me', name: '我', isMe: true }, { id: 'a', name: '小明' }, { id: 'b', name: '小红' }
];
aaSandbox.state.records = [
  { id: 'r1', type: 'expense', amount: 9000, date: '2026-12-28', split: { payer: 'me', participants: ['me', 'a', 'b'], mode: 'equal' } },
  { id: 'r2', type: 'expense', amount: 2000, date: '2026-12-28', split: { payer: 'a', participants: ['me', 'a'], mode: 'equal' } }
];
const plan = plain(aaSandbox.aaSettlePlan());
assert.deepStrictEqual(plan, [{ from: 'a', to: 'me', amount: 2000 }, { from: 'b', to: 'me', amount: 3000 }]);
// 登记结算后净额归零
aaSandbox.state.meta.settlements = plan.map((p, i) => ({ id: 's' + i, from: p.from, to: p.to, amount: p.amount }));
assert.deepStrictEqual(plain(aaSandbox.aaSettlePlan()), []);

// 连续打卡统计
const today = new Date();
const d0 = d => d.getFullYear() + '-' + aaPad(d.getMonth() + 1) + '-' + aaPad(d.getDate());
aaSandbox.state.records = [
  { date: d0(aaSandbox.addDays(today, -1)) }, { date: d0(aaSandbox.addDays(today, -2)) }
];
assert.strictEqual(aaSandbox.checkInStats().streak, 2);

// 自动分类规则 / 汇率换算 / 账单对比纯函数
const extraSandbox = { state: { records: [], meta: { catRules: [] } } };
Object.assign(extraSandbox, {
  money: (c) => (c / 100).toFixed(2),
  signedMoney: (c) => (c >= 0 ? '+' : '-') + (Math.abs(c) / 100).toFixed(2),
  deepClone: v => JSON.parse(JSON.stringify(v)),
  esc: s => String(s == null ? '' : s),
  catById: (t, id) => ({ name: id, icon: '', color: '#333333' }),
  catIconHTML: () => '',
  monthKeyOf: d => d.getFullYear() + '-' + aaPad(d.getMonth() + 1),
  ymd: d => d.getFullYear() + '-' + aaPad(d.getMonth() + 1) + '-' + aaPad(d.getDate()),
  parseYmd: s => { const a = String(s).split('-').map(Number); return new Date(a[0], (a[1] || 1) - 1, a[2] || 1); }
});
vm.createContext(extraSandbox);
vm.runInContext([
  extractFunction(appScript, 'matchCatRules'),
  extractFunction(appScript, 'fxConvert'),
  extractFunction(appScript, 'compareStats')
].join('\n'), extraSandbox);

// 自定义分类规则：类型匹配 + 关键词命中，且类型不符时不命中
const catRules = [
  { id: 'r1', type: 'expense', kw: ['瑞幸', '星巴克'], cat: 'drink' },
  { id: 'r2', type: 'income', kw: ['工资'], cat: 'salary' }
];
assert.strictEqual(extraSandbox.matchCatRules('瑞幸咖啡 28元', 'expense', catRules), 'drink');
assert.strictEqual(extraSandbox.matchCatRules('星巴克', 'income', catRules), null);
assert.strictEqual(extraSandbox.matchCatRules('工资到账', 'income', catRules), 'salary');
assert.strictEqual(extraSandbox.matchCatRules('午饭', 'expense', catRules), null);

// 汇率换算：双向且金额校验
assert.strictEqual(extraSandbox.fxConvert(100, 7.2, 'toCny'), 720);
assert.strictEqual(extraSandbox.fxConvert(720, 7.2, 'toFx'), 100);
assert.strictEqual(extraSandbox.fxConvert(100, 0, 'toCny'), null);
assert.strictEqual(extraSandbox.fxConvert('abc', 7.2, 'toCny'), null);

// 账单对比：分类涨跌与百分比
const cmp = plain(extraSandbox.compareStats('2026-11', '2026-12',
  { expense: 10000, income: 50000, count: 5, byCat: [{ cat: 'food', amount: 6000 }, { cat: 'traffic', amount: 4000 }] },
  { expense: 15000, income: 50000, count: 7, byCat: [{ cat: 'food', amount: 9000 }, { cat: 'traffic', amount: 1000 }, { cat: 'fun', amount: 5000 }] }
));
assert.strictEqual(cmp.expDelta, 5000);
assert.strictEqual(cmp.expPct, 50);
assert.strictEqual(cmp.b.count, 7);
const food = cmp.rows.find(r => r.cat === 'food');
assert.strictEqual(food.delta, 3000);
assert.strictEqual(food.pct, 50);
const traffic = cmp.rows.find(r => r.cat === 'traffic');
assert.strictEqual(traffic.delta, -3000);
assert.strictEqual(traffic.pct, -75);
const fun = cmp.rows.find(r => r.cat === 'fun');
assert.strictEqual(fun.pct, null);
assert.strictEqual(cmp.rows[0].cat, 'fun');

// 本地 API：金额转换 / 查询串解析 / 工具清单 / 路由分发
const apiSandbox = {};
vm.createContext(apiSandbox);
vm.runInContext([
  extractConst(appScript, 'MAX_CENTS'),
  extractFunction(appScript, 'apiYuanToCents'),
  extractFunction(appScript, 'apiParseQuery'),
  extractFunction(appScript, 'liziApiTools'),
  extractFunction(appScript, 'apiHandleRequest')
].join('\n'), apiSandbox);
assert.strictEqual(apiSandbox.apiYuanToCents(25.5), 2550);
assert.strictEqual(apiSandbox.apiYuanToCents('0.01'), 1);
assert.strictEqual(apiSandbox.apiYuanToCents(0), null);
assert.strictEqual(apiSandbox.apiYuanToCents(-3), null);
assert.strictEqual(apiSandbox.apiYuanToCents('abc'), null);
assert.strictEqual(apiSandbox.apiYuanToCents(true), null);
assert.strictEqual(vm.runInContext('MAX_CENTS', apiSandbox), 9000000000000);
assert.strictEqual(apiSandbox.apiYuanToCents(90000000000), 9000000000000, 'API 金额上限边界应通过');
assert.strictEqual(apiSandbox.apiYuanToCents(90000000000.01), null, 'API 金额超过上限应拒绝');
assert.strictEqual(apiSandbox.apiYuanToCents(Infinity), null);
assert.strictEqual(apiSandbox.apiYuanToCents(NaN), null);
assert.strictEqual(apiSandbox.apiYuanToCents('1e999'), null);
assert.deepStrictEqual(JSON.parse(JSON.stringify(apiSandbox.apiParseQuery('month=2026-12&q=%E5%8D%88%E9%A4%90&limit=10'))), { month: '2026-12', q: '午餐', limit: '10' });
assert.deepStrictEqual(JSON.parse(JSON.stringify(apiSandbox.apiParseQuery('bad%=1&month=2026-12'))), { 'bad%': '1', month: '2026-12' });
const toolList = JSON.parse(JSON.stringify(apiSandbox.liziApiTools()));
assert.ok(toolList.length >= 12, 'expected at least 12 API tools');
assert.strictEqual(new Set(toolList.map(t => t.name)).size, toolList.length, 'tool names must be unique');
for (const t of toolList) {
  assert.ok(t.name && t.description && t.inputSchema && t.inputSchema.type === 'object', 'tool schema missing for ' + t.name);
}
assert.strictEqual(toolList.find(t => t.name === 'add_record').inputSchema.properties.amount.maximum, 90000000000);
assert.strictEqual(toolList.find(t => t.name === 'set_budget').inputSchema.properties.amount.maximum, 90000000000);
const toolsRes = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('GET', '/api/tools', '', '')));
assert.strictEqual(toolsRes.ok, true);
assert.strictEqual(toolsRes.data.tools.length, toolList.length);
const nf = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('GET', '/api/not-exist', '', '')));
assert.strictEqual(nf.ok, false);
assert.strictEqual(nf.status, 404);
const badJson = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('POST', '/api/records', '', '{bad')));
assert.strictEqual(badJson.ok, false);
assert.strictEqual(badJson.error, 'invalid_json');

console.log('HTML utility checks passed');
// 数据丢失回归测试：元数据字段保留、恶意/畸形元数据清洗、导入原子性与保存失败回滚。
function extractBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert(start >= 0, `Start marker not found: ${startMarker}`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  assert(end > start, `End marker not found: ${endMarker}`);
  return source.slice(start, end).trim();
}

const backupSandbox = {};
vm.createContext(backupSandbox);
vm.runInContext([
  'const IMPORT_LIMITS = Object.freeze({ MAX_IMPORT_FILE_BYTES: 20 * 1024 * 1024, MAX_UNZIP_BYTES: 64 * 1024 * 1024, MAX_IMPORT_RECORDS: 50000, MAX_IMPORT_CUSTOM_CATS: 200, MAX_CSV_CHARS: 10 * 1024 * 1024, MAX_CSV_ROWS: 50000, MAX_XLSX_ENTRIES: 512, MAX_XLSX_UNCOMPRESSED_ENTRY: 32 * 1024 * 1024, MAX_XLSX_SHARED_STRINGS: 100000, MAX_XLSX_ROWS: 50000, MAX_XLSX_CELLS: 500000, MAX_PDF_PAGES: 200, MIN_BACKUP_ITER: 10000, MAX_BACKUP_ITER: 2000000, MAX_BACKUP_CIPHERTEXT: 20 * 1024 * 1024 });',
  extractConst(appScript, 'SAFE_ID_RE'),
  extractConst(appScript, 'MAX_CENTS'),
  extractFunction(appScript, 'validRecordTs'),
  extractFunction(appScript, 'recordUpdatedAt'),
  extractFunction(appScript, 'touchRecord'),
  extractConst(appScript, 'parseYmd'),
  extractConst(appScript, 'own'),
  extractConst(appScript, 'uid'),
  extractConst(appScript, 'isPayId'),
  extractConst(appScript, 'CUSTOM_CAT_COLORS'),
  extractConst(appScript, 'DEFAULT_HOME_MODULES'),
  'const HOME_MODULES = ["overview","periods","recent","daily","category","budget","calendar","top5","monthly","savings","ticket"].map(function(id){ return { id: id }; });',
  'const PAY_MAP = { wechat:{}, alipay:{}, bankcard:{}, cash:{}, other:{} };',
  extractFunction(appScript, 'isValidImportDate'),
  extractFunction(appScript, 'cleanImportText'),
  extractFunction(appScript, 'normImportId'),
  extractFunction(appScript, 'parseTags'),
  extractFunction(appScript, 'sanitizeCentsValue'),
  extractFunction(appScript, 'sanitizeIncomeGoalValue'),
  extractFunction(appScript, 'sanitizeAlertsObject'),
  extractFunction(appScript, 'sanitizeRecurringRule'),
  extractFunction(appScript, 'sanitizeDebtPayment'),
  extractFunction(appScript, 'sanitizeDebt'),
  extractFunction(appScript, 'sanitizeSavingsGoal'),
  extractFunction(appScript, 'sanitizeCatBudgets'),
  extractFunction(appScript, 'sanitizeTemplate'),
  extractFunction(appScript, 'sanitizeCardsList'),
  extractFunction(appScript, 'sanitizeMembersValue'),
  extractFunction(appScript, 'sanitizeSettlementItem'),
  extractFunction(appScript, 'sanitizeSettlementsValue'),
  extractFunction(appScript, 'sanitizeRecordSplit'),
  extractFunction(appScript, 'sanitizeDeletedRecordItem'),
  extractFunction(appScript, 'sanitizeDeletedRecordsValue'),
  extractFunction(appScript, 'sanitizeRecordTombstoneItem'),
  extractFunction(appScript, 'sanitizeRecordTombstonesValue'),
  extractFunction(appScript, 'addRecordTombstone'),
  extractFunction(appScript, 'removeRecordTombstone'),
  extractFunction(appScript, 'sanitizeDeletedLedgerItem'),
  extractFunction(appScript, 'sanitizeDeletedLedgersValue'),
  extractFunction(appScript, 'sanitizeCatRuleItem'),
  extractFunction(appScript, 'sanitizeCatRulesValue'),
  extractFunction(appScript, 'sanitizeFxRatesValue'),
  extractFunction(appScript, 'catAvatarSvg'),
  extractFunction(appScript, 'sanitizeCustomCatEntry'),
  extractFunction(appScript, 'sanitizeCustomCatList'),
  extractFunction(appScript, 'sanitizeCloudOcrConfig'),
  extractConst(appScript, 'AI_VISION_DEFAULTS'),
  extractFunction(appScript, 'sanitizeAiVisionConfig'),
  extractFunction(appScript, 'sanitizeAlertStateValue'),
  extractConst(appScript, 'GLOBAL_API_CFG_KEY'),
  'var globalApiCfgCache = null; var globalApiCfgDirty = false; var apiCfgMigratedLegacy = false; var legacyApiTokenPending = ""; var apiSessionToken = ""; var apiRuntime = { running: false, port: 0 };',
  extractFunction(appScript, 'sanitizeApiCfgValue'),
  extractFunction(appScript, 'legacyApiTokenValue'),
  extractFunction(appScript, 'readGlobalApiCfgRaw'),
  extractFunction(appScript, 'readGlobalApiCfg'),
  extractFunction(appScript, 'persistGlobalApiCfg'),
  extractFunction(appScript, 'clearGlobalApiCfg'),
  extractFunction(appScript, 'globalApiCfg'),
  extractFunction(appScript, 'nativeSecretBridge'),
  extractFunction(appScript, 'migrateLegacyApiTokenToNative'),
  extractFunction(appScript, 'migrateLegacyApiCfg'),
  extractFunction(appScript, 'sanitizeLocalRecord'),
  extractFunction(appScript, 'sanitizeLocalRecords'),
  extractFunction(appScript, 'sanitizeLocalLedger'),
  extractFunction(appScript, 'apiNative'),
  extractFunction(appScript, 'apiCfg'),
  extractFunction(appScript, 'apiStopServer'),
  extractFunction(appScript, 'apiHasStoredToken'),
  extractFunction(appScript, 'apiRegenerateTokenNative'),
  extractFunction(appScript, 'apiClearStoredToken'),
  extractFunction(appScript, 'apiRefreshRuntime'),
  extractFunction(appScript, 'apiStartServer'),
  extractFunction(appScript, 'apiStopAndClearGlobalCfg'),
  extractFunction(appScript, 'apiRestoreGlobalCfg'),
  extractFunction(appScript, 'apiInit'),
  extractFunction(appScript, 'normalizeMetaObject'),
  extractFunction(appScript, 'newLedgerObject'),
  extractFunction(appScript, 'activeLedger'),
  extractFunction(appScript, 'syncActiveLedgerSnapshot'),
  extractFunction(appScript, 'syncStateFromActiveLedger'),
  extractFunction(appScript, 'ledgerById'),
  extractFunction(appScript, 'deepClone'),
  extractFunction(appScript, 'sanitizeImportedRecord'),
  extractFunction(appScript, 'recordContentKey'),
  extractFunction(appScript, 'mergeRecordsArray'),
  extractBetween(appScript, 'function mergeCustomCatsInto(meta, src){', 'function mergeMetaInto('),
  extractFunction(appScript, 'mergeMetaInto'),
  extractFunction(appScript, 'mergeDeletedLedgerLists'),
  extractFunction(appScript, 'collectTopLevelDeletedLedgers'),
  extractFunction(appScript, 'deletedLedgerBin'),
  extractFunction(appScript, 'saveOrRollback'),
  extractFunction(appScript, 'switchLedger'),
  extractFunction(appScript, 'createLedger'),
  extractFunction(appScript, 'deleteLedger'),
  extractFunction(appScript, 'renameLedger'),
  extractFunction(appScript, 'ledgerRestore'),
  extractFunction(appScript, 'ledgerPurge'),
  extractFunction(appScript, 'listCorruptQuarantineKeys'),
  extractFunction(appScript, 'pruneCorruptQuarantine'),
  extractFunction(appScript, 'quarantineCorruptState'),
  extractFunction(appScript, 'loadState'),
  extractFunction(appScript, 'sanitizeLedgerForBackup'),
  extractFunction(appScript, 'buildBackupObject'),
  extractFunction(appScript, 'mergeBackupObject'),
  extractFunction(appScript, 'rescheduleLedgerReminders'),
].join('\n'), backupSandbox);

backupSandbox.saveCalls = [];
backupSandbox.failSave = false;
backupSandbox.savedJson = '';
backupSandbox.toasts = [];
backupSandbox.renderCalls = 0;
backupSandbox.closeCalls = 0;
backupSandbox.reminderReschedules = 0;
backupSandbox.scheduleRecurringNotifications = function(){ backupSandbox.reminderReschedules++; };
backupSandbox.scheduleDailyReminder = function(){ backupSandbox.reminderReschedules++; };
backupSandbox.save = function(opts){
  backupSandbox.saveCalls.push(!!(opts && opts.silent));
  if (backupSandbox.failSave) return false;
  backupSandbox.savedJson = JSON.stringify(backupSandbox.state);
  return true;
};
backupSandbox.render = function(){ backupSandbox.renderCalls++; };
backupSandbox.closeToolPage = function(){ backupSandbox.closeCalls++; };
backupSandbox.toast = function(msg){ backupSandbox.toasts.push(String(msg)); };
backupSandbox.getCards = function(){ return (backupSandbox.state.meta && backupSandbox.state.meta.cards) || []; };
backupSandbox.ui = {};
backupSandbox.monthKeyOf = function(d){ return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); };
backupSandbox.window = { scrollTo: function(){} };
backupSandbox.renderToolPage = function(){ backupSandbox.renderCalls++; };

function resetBackupState() {
  backupSandbox.state = { activeLedgerId: 'l_daily', records: [], budget: 0, meta: {}, ledgers: [], deletedLedgers: [] };
  backupSandbox.saveCalls = [];
  backupSandbox.failSave = false;
  backupSandbox.savedJson = '';
  backupSandbox.toasts = [];
  backupSandbox.renderCalls = 0;
  backupSandbox.closeCalls = 0;
  vm.runInContext('syncStateFromActiveLedger();', backupSandbox);
}
function snapshotState() { return JSON.parse(JSON.stringify(backupSandbox.state)); }

// 1. 新账本导入：收入目标、提醒、首页布局、AA 分账/回收站/规则/汇率等新功能元数据都保留
resetBackupState();
const richBackup = {
  app: '栗子记账',
  version: 4,
  ledgers: [{
    id: 'l_import',
    name: '导入账本',
    icon: '📥',
    template: 'daily',
    budget: 500000,
    records: [
      { id: 'rec_1', type: 'expense', amount: 1200, cat: 'other', date: '2026-12-20', note: '测试' },
      { id: 'rec_2', type: 'expense', amount: 3000, cat: 'other', date: '2026-12-21', note: 'AA 午餐', split: { payer: 'me', participants: ['me', 'm_1'], mode: 'exact', exact: { me: 1000, m_1: 2000 } } }
    ],
    meta: {
      featurePackVersion: 3,
      cards: ['招商银行', '招商银行', '   '],
      lastPay: 'alipay', lastPayAcct: '余额',
      incomeGoal: '12300',
      alerts: { budgetEnabled: false, recurringEnabled: true, dailyEnabled: true, dailyTime: '08:15' },
      homeModules: ['overview', 'savings', 'category'],
      customCats: { expense: [{ id: 'c_1', name: '宠物', icon: '🐱', color: '#FF0000' }], income: [] },
      recurring: [
        { id: 'rc_1', type: 'expense', amount: '1000', cat: 'other', note: '房租', freq: 'monthly', dayOfMonth: 1, month: 1, nextDate: '2027-01-01', auto: true, enabled: true, pay: 'wechat' },
        { id: 'rc_xss', type: 'expense"><img src=x onerror=1>', amount: 100, nextDate: '2027-01-01' },
        { id: 'rc_neg', type: 'expense', amount: -5, nextDate: '2027-01-01' }
      ],
      debts: [{ id: 'db_1', type: 'receivable', person: '张三', amount: '5000', date: '2026-12-01', payments: [{ id: 'dp_1', amount: '1000', date: '2026-12-02' }] }],
      catBudgets: { c_1: '20000' },
      templates: [{ id: 'tp_1', name: '午餐', type: 'expense', amount: 2500, cat: 'other', pay: 'wechat' }],
      savingsGoal: { name: '旅行', target: 800000, manualSaved: '10000' },
      members: [{ id: 'me', name: '我', isMe: true }, { id: 'm_1', name: '小王', isMe: false }, { id: 'bad id', name: '无效', isMe: false }],
      settlements: [{ id: 's_1', from: 'm_1', to: 'me', amount: '500', date: '2026-12-20', note: 'AA 结算' }],
      deletedRecords: [{ id: 'del_1', deletedAt: 1700000000000, ledgerId: 'l_import', record: { id: 'del_1', type: 'expense', amount: 300, cat: 'other', date: '2026-12-05', split: { payer: 'me', participants: ['me', 'm_1'], mode: 'equal' } } }],
      deletedLedgers: [{ id: 'l_old', deletedAt: 1700000000000, ledger: { id: 'l_old', name: '旧账本', icon: '📦', template: 'daily', budget: 10000, records: [{ id: 'old_rec', type: 'expense', amount: 400, cat: 'other', date: '2026-11-01' }], meta: { incomeGoal: 4200, recurring: [{ id: 'rc_old', type: 'income', amount: '200', cat: 'other', freq: 'monthly', nextDate: '2027-01-01' }] } } }],
      catRules: [{ id: 'rule_1', type: 'expense', kw: ['瑞幸', '星巴克', '瑞幸'], cat: 'food' }, { id: 'rule_bad', type: 'expense', kw: [], cat: 'food' }],
      fxRates: { usd: '7.2', 'bad key': 3 },
      fxAutoRates: { usd: '6.6', eur: '7.9' },
      fxMode: 'auto',
      fxAutoSync: true,
      fxRateDate: '2026-12-28',
      fxSyncAt: 1798400000000,
      fxSource: 'Frankfurter（api.frankfurter.dev）'
    }
  }],
  activeLedgerId: 'l_import'
};
backupSandbox.reminderReschedules = 0;
const richResult = backupSandbox.mergeBackupObject(richBackup);
assert.strictEqual(richResult.added, 2);
assert.strictEqual(backupSandbox.reminderReschedules, 2);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_import');
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 12300);
assert.strictEqual(backupSandbox.state.meta.alerts.budgetEnabled, false);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyEnabled, true);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyTime, '08:15');
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.homeModules)), ['overview', 'savings', 'category']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.cards)), ['招商银行']);
assert.strictEqual(backupSandbox.state.meta.lastPay, 'alipay');
assert.strictEqual(backupSandbox.state.meta.lastPayAcct, '余额');
assert.strictEqual(backupSandbox.state.meta.recurring.length, 1);
assert.strictEqual(backupSandbox.state.meta.recurring[0].amount, 1000);
assert.strictEqual(backupSandbox.state.meta.recurring[0].note, '房租');
assert.strictEqual(backupSandbox.state.meta.debts.length, 1);
assert.strictEqual(backupSandbox.state.meta.debts[0].amount, 5000);
assert.strictEqual(backupSandbox.state.meta.debts[0].payments[0].amount, 1000);
assert.strictEqual(backupSandbox.state.meta.catBudgets.c_1, 20000);
assert.strictEqual(backupSandbox.state.meta.templates.length, 1);
assert.strictEqual(backupSandbox.state.meta.templates[0].amount, 2500);
assert.strictEqual(backupSandbox.state.meta.customCats.expense.length, 1);
assert.strictEqual(backupSandbox.state.meta.customCats.expense[0].name, '宠物');
assert.strictEqual(backupSandbox.state.meta.savingsGoal.target, 800000);
assert.strictEqual(backupSandbox.state.meta.savingsGoal.manualSaved, 10000);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.members)), [
  { id: 'me', name: '我', isMe: true }, { id: 'm_1', name: '小王', isMe: false }
]);
assert.strictEqual(backupSandbox.state.meta.settlements.length, 1);
assert.strictEqual(backupSandbox.state.meta.settlements[0].amount, 500);
assert.strictEqual(backupSandbox.state.meta.deletedRecords.length, 1);
assert.strictEqual(backupSandbox.state.meta.deletedRecords[0].record.split.mode, 'equal');
assert.strictEqual(backupSandbox.state.deletedLedgers.length, 1);
assert.strictEqual(backupSandbox.state.deletedLedgers[0].ledger.meta.incomeGoal, 4200);
assert.strictEqual(backupSandbox.state.deletedLedgers[0].ledger.records.length, 1);
assert.strictEqual(backupSandbox.state.meta.deletedLedgers.length, 0, '账本回收站应位于顶层，不再留在账本 meta');
assert.strictEqual(backupSandbox.state.meta.catRules.length, 1);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.catRules[0].kw)), ['瑞幸', '星巴克']);
assert.strictEqual(backupSandbox.state.meta.fxRates.USD, 7.2);
assert.strictEqual(Object.keys(backupSandbox.state.meta.fxRates).length, 1);
assert.strictEqual(backupSandbox.state.meta.fxAutoRates.USD, 6.6);
assert.strictEqual(backupSandbox.state.meta.fxAutoRates.EUR, 7.9);
assert.strictEqual(backupSandbox.state.meta.fxMode, 'auto');
assert.strictEqual(backupSandbox.state.meta.fxAutoSync, true);
assert.strictEqual(backupSandbox.state.meta.fxRateDate, '2026-12-28');
assert.strictEqual(backupSandbox.state.meta.fxSyncAt, 1798400000000);
assert.strictEqual(backupSandbox.state.meta.fxSource, 'Frankfurter（api.frankfurter.dev）');
const fxBackupExport = backupSandbox.buildBackupObject();
const fxExportLedger = fxBackupExport.ledgers.find(function(l){ return l.id === 'l_import'; });
assert(fxExportLedger, 'exported backup must contain imported ledger');
assert.strictEqual(fxExportLedger.meta.fxRates.USD, 7.2);
assert.strictEqual(fxExportLedger.meta.fxAutoRates.USD, 6.6);
assert.strictEqual(fxExportLedger.meta.fxMode, 'auto');
assert.strictEqual(fxExportLedger.meta.fxAutoSync, true);
assert.strictEqual(fxExportLedger.meta.fxRateDate, '2026-12-28');
assert.strictEqual(fxExportLedger.meta.fxSource, 'Frankfurter（api.frankfurter.dev）');
assert.strictEqual(backupSandbox.state.records.length, 2);
assert.strictEqual(backupSandbox.state.records[0].id, 'rec_1');
const importedSplitRec = backupSandbox.state.records.find(r => r.id === 'rec_2');
assert.deepStrictEqual(JSON.parse(JSON.stringify(importedSplitRec.split)), { payer: 'me', participants: ['me', 'm_1'], mode: 'exact', exact: { me: 1000, m_1: 2000 } });
assert.strictEqual(backupSandbox.saveCalls[0], true);
assert(backupSandbox.toasts.some(function(t){ return t.includes('导入完成：新增 2 条'); }));

// 2. 已有账本导入：raw 中有 incomeGoal/alerts 时覆盖；raw 中没有时不能把已有提醒重置为默认
resetBackupState();
backupSandbox.state.meta.incomeGoal = 5000;
backupSandbox.state.meta.alerts = { budgetEnabled: true, recurringEnabled: true, dailyEnabled: true, dailyTime: '09:00' };
backupSandbox.state.meta.homeModules = ['overview', 'category'];
const existingBackupNoAlerts = {
  ledgers: [{
    id: 'l_daily', name: '日常账本', records: [],
    meta: { homeModules: ['top5', 'budget'] }
  }],
  activeLedgerId: 'l_daily'
};
backupSandbox.mergeBackupObject(existingBackupNoAlerts);
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 5000);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyEnabled, true);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyTime, '09:00');
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.homeModules)), ['overview', 'category']);
const existingBackupWithAlerts = {
  ledgers: [{
    id: 'l_daily', name: '日常账本', records: [],
    meta: { incomeGoal: 8800, alerts: { dailyEnabled: false, dailyTime: '07:30' } }
  }],
  activeLedgerId: 'l_daily'
};
backupSandbox.mergeBackupObject(existingBackupWithAlerts);
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 8800);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyEnabled, false);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyTime, '07:30');

// 3. 旧版无 ledgers 顶层备份：收入目标/alerts/元数据同样可恢复
resetBackupState();
backupSandbox.mergeBackupObject({
  records: [{ id: 'old_1', type: 'income', amount: 100, cat: 'other', date: '2026-12-01' }],
  incomeGoal: 6600,
  alerts: { dailyEnabled: true, dailyTime: '06:30' },
  meta: {
    recurring: [{ id: 'rc_old', type: 'income', amount: '300', cat: 'other', freq: 'monthly', nextDate: '2027-02-01' }],
    debts: [{ id: 'db_old', type: 'payable', person: '李四', amount: 800, date: '2026-12-01' }],
    savingsGoal: { name: '旅行', target: 500000 },
    catBudgets: { other: 10000 }
  }
});
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 6600);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyEnabled, true);
assert.strictEqual(backupSandbox.state.meta.alerts.dailyTime, '06:30');
assert.strictEqual(backupSandbox.state.records.length, 1);
assert.strictEqual(backupSandbox.state.meta.recurring.length, 1);
assert.strictEqual(backupSandbox.state.meta.recurring[0].amount, 300);
assert.strictEqual(backupSandbox.state.meta.debts.length, 1);
assert.strictEqual(backupSandbox.state.meta.savingsGoal.target, 500000);
assert.strictEqual(backupSandbox.state.meta.catBudgets.other, 10000);

// 4. 导入中途失败必须是原子的：第一个账本的改动也要回滚
resetBackupState();
backupSandbox.state.records.push({ id: 'keep_1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-10', time: '12:00', note: '原有' });
vm.runInContext('syncActiveLedgerSnapshot();', backupSandbox);
const beforeAtomic = snapshotState();
const tooMany = [];
for (let i = 0; i < 50001; i++) tooMany.push({ id: 'r_' + i, type: 'expense', amount: 1, cat: 'other', date: '2026-12-01' });
assert.throws(function(){
  backupSandbox.mergeBackupObject({
    ledgers: [
      { id: 'l_new_atomic', name: '先导入的账本', records: [{ id: 'new_1', type: 'expense', amount: 200, cat: 'other', date: '2026-12-02' }], meta: { incomeGoal: 9999 } },
      { id: 'l_bad_second', name: '超限账本', records: tooMany, meta: {} }
    ],
    activeLedgerId: 'l_new_atomic'
  });
}, /流水超过 50000 条/);
assert.deepStrictEqual(snapshotState(), beforeAtomic);
assert.strictEqual(backupSandbox.toasts.some(function(t){ return t.includes('导入完成'); }), false);

// 5. 保存失败必须回滚，且不能提示成功
resetBackupState();
const beforeSaveFail = snapshotState();
backupSandbox.failSave = true;
assert.throws(function(){
  backupSandbox.mergeBackupObject({
    ledgers: [{ id: 'l_save_fail', name: '保存失败', records: [], meta: { incomeGoal: 12300 } }],
    activeLedgerId: 'l_save_fail'
  });
}, /保存失败/);
assert.deepStrictEqual(snapshotState(), beforeSaveFail);
assert.strictEqual(backupSandbox.saveCalls.length, 1);
assert.strictEqual(backupSandbox.saveCalls[0], true);
assert.strictEqual(backupSandbox.toasts.some(function(t){ return t.includes('导入完成'); }), false);

// 6. 账本数量超限时整体拒绝，不修改状态
resetBackupState();
const beforeTooManyLedgers = snapshotState();
const ledgers51 = [];
for (let i = 0; i < 51; i++) ledgers51.push({ id: 'l_' + i, name: '账本' + i, records: [], meta: {} });
assert.throws(function(){ backupSandbox.mergeBackupObject({ ledgers: ledgers51 }); }, /账本数量过多/);
assert.deepStrictEqual(snapshotState(), beforeTooManyLedgers);
assert.strictEqual(backupSandbox.saveCalls.length, 0);

// 6.1 多账本/AA 分账/分类/预算完整恢复：已有账本的预算、分类和预算配置必须由备份覆盖并保留 AA 分账
resetBackupState();
backupSandbox.state.budget = 100000;
backupSandbox.state.records.push({ id: 'old_keep', type: 'expense', amount: 500, cat: 'other', date: '2026-12-01' });
backupSandbox.state.meta.customCats = { expense: [{ id: 'c_existing', name: '旧分类', icon: '🍔', color: '#111111' }], income: [] };
backupSandbox.state.meta.catBudgets = { food: 5000 };
backupSandbox.state.meta.hiddenCats = { expense: [], income: [] };
vm.runInContext('syncActiveLedgerSnapshot();', backupSandbox);
const multiBackup = {
  app: '栗子记账', version: 4, activeLedgerId: 'l_trip',
  ledgers: [
    {
      id: 'l_daily', name: '旅行账本', icon: '✈️', template: 'travel', budget: 777700,
      records: [
        { id: 'old_keep', type: 'expense', amount: 800, cat: 'other', date: '2026-12-02', createdAt: 1700000000000, updatedAt: 1790000000000 },
        { id: 'rec_a', type: 'expense', amount: 12000, cat: 'c_trip', date: '2026-12-22', note: 'AA 门票', split: { payer: 'me', participants: ['me', 'm_a'], mode: 'exact', exact: { me: 5000, m_a: 7000 } } }
      ],
      meta: {
        incomeGoal: 4321,
        customCats: { expense: [
          { id: 'c_existing', name: '新名字', icon: '🍕', color: '#222222' },
          { id: 'c_trip', name: '门票', icon: '🎫', color: '#333333' }
        ], income: [] },
        hiddenCats: { expense: ['food'], income: [] },
        catBudgets: { food: 9999, c_trip: 12345 },
        members: [{ id: 'me', name: '我', isMe: true }, { id: 'm_a', name: '小A', isMe: false }],
        settlements: [{ id: 's_a', from: 'm_a', to: 'me', amount: 300, date: '2026-12-20', note: 'AA 结算' }]
      }
    },
    {
      id: 'l_trip', name: '学习账本', icon: '🎓', template: 'campus', budget: 250000,
      records: [
        { id: 'rec_b', type: 'expense', amount: 3000, cat: 'c_school', date: '2026-12-23', note: 'AA 教材', split: { payer: 'm_b', participants: ['me', 'm_b'], mode: 'equal' } }
      ],
      meta: {
        incomeGoal: 5000,
        customCats: { expense: [{ id: 'c_school', name: '教材', icon: '📚', color: '#444444' }], income: [] },
        hiddenCats: { expense: ['treat'], income: [] },
        catBudgets: { c_school: 60000 },
        members: [{ id: 'me', name: '我', isMe: true }, { id: 'm_b', name: '小B', isMe: false }],
        settlements: [{ id: 's_b', from: 'm_b', to: 'me', amount: 400, date: '2026-12-21', note: 'AA 结算' }],
        alerts: { dailyEnabled: false, dailyTime: '07:00' }
      }
    }
  ]
};
const multiRes = backupSandbox.mergeBackupObject(multiBackup);
assert.strictEqual(multiRes.updated, 1);
assert.strictEqual(multiRes.added, 2);
const ledgersById = {};
backupSandbox.state.ledgers.forEach(l => { ledgersById[l.id] = l; });
assert.deepStrictEqual(Object.keys(ledgersById).sort(), ['l_daily', 'l_trip']);
const dailyLedger = ledgersById.l_daily;
assert.strictEqual(dailyLedger.name, '旅行账本');
assert.strictEqual(dailyLedger.icon, '✈️');
assert.strictEqual(dailyLedger.template, 'travel');
assert.strictEqual(dailyLedger.budget, 777700);
assert.strictEqual(dailyLedger.records.length, 2);
const dailyRecA = dailyLedger.records.find(r => r.id === 'rec_a');
assert.deepStrictEqual(plain(dailyRecA.split), { payer: 'me', participants: ['me', 'm_a'], mode: 'exact', exact: { me: 5000, m_a: 7000 } });
assert.strictEqual(dailyLedger.meta.customCats.expense.find(c => c.id === 'c_existing').name, '新名字');
assert.strictEqual(dailyLedger.meta.customCats.expense.find(c => c.id === 'c_existing').color, '#222222');
assert.ok(dailyLedger.meta.customCats.expense.some(c => c.id === 'c_trip' && c.name === '门票'));
assert.ok(dailyLedger.meta.hiddenCats.expense.includes('food'));
assert.strictEqual(dailyLedger.meta.catBudgets.food, 9999);
assert.strictEqual(dailyLedger.meta.catBudgets.c_trip, 12345);
assert.deepStrictEqual(plain(dailyLedger.meta.members), [{ id: 'me', name: '我', isMe: true }, { id: 'm_a', name: '小A', isMe: false }]);
assert.strictEqual(dailyLedger.meta.settlements[0].amount, 300);
const tripLedger = ledgersById.l_trip;
assert.strictEqual(tripLedger.name, '学习账本');
assert.strictEqual(tripLedger.icon, '🎓');
assert.strictEqual(tripLedger.template, 'campus');
assert.strictEqual(tripLedger.budget, 250000);
assert.strictEqual(tripLedger.records.length, 1);
assert.deepStrictEqual(plain(tripLedger.records[0].split), { payer: 'm_b', participants: ['me', 'm_b'], mode: 'equal' });
assert.ok(tripLedger.meta.customCats.expense.some(c => c.id === 'c_school' && c.name === '教材'));
assert.ok(tripLedger.meta.hiddenCats.expense.includes('treat'));
assert.strictEqual(tripLedger.meta.catBudgets.c_school, 60000);
assert.strictEqual(tripLedger.meta.incomeGoal, 5000);
assert.strictEqual(tripLedger.meta.alerts.dailyTime, '07:00');
assert.strictEqual(tripLedger.meta.settlements[0].amount, 400);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_trip');
assert.strictEqual(backupSandbox.state.budget, 250000);
assert.strictEqual(backupSandbox.state.records.length, 1);
assert.strictEqual(backupSandbox.state.records[0].id, 'rec_b');
assert.strictEqual(backupSandbox.state.meta.catBudgets.c_school, 60000);

// 再次导入更新后的备份：同 id 的 AA 成员、结算、分类预算、账本预算按备份更新且不产生重复
multiBackup.ledgers[1].name = '学习账本（新）';
multiBackup.ledgers[1].budget = 260000;
multiBackup.ledgers[1].meta.members[1].name = '小B改名';
multiBackup.ledgers[1].meta.settlements[0].amount = 450;
multiBackup.ledgers[1].meta.catBudgets.c_school = 65000;
backupSandbox.mergeBackupObject(multiBackup);
const tripLedger2 = backupSandbox.state.ledgers.find(l => l.id === 'l_trip');
assert.strictEqual(tripLedger2.name, '学习账本（新）');
assert.strictEqual(tripLedger2.budget, 260000);
assert.strictEqual(tripLedger2.meta.members.length, 2);
assert.strictEqual(tripLedger2.meta.members[1].name, '小B改名');
assert.strictEqual(tripLedger2.meta.settlements.length, 1);
assert.strictEqual(tripLedger2.meta.settlements[0].amount, 450);
assert.strictEqual(tripLedger2.meta.catBudgets.c_school, 65000);
assert.strictEqual(backupSandbox.state.budget, 260000);

// 导出必须保留多账本、AA/分类/预算，同时不泄露本地 API Token 与 WebDAV 配置
backupSandbox.state.meta.api = { enabled: true, port: 18765, token: 'secret-api-token' };
backupSandbox.state.meta.webdav = { url: 'https://dav.example.com/x', user: 'u' };
const exportedMulti = backupSandbox.buildBackupObject();
assert.strictEqual(exportedMulti.version, 4);
assert.strictEqual(exportedMulti.ledgers.length, 2);
assert.strictEqual(exportedMulti.budget, 260000);
assert.strictEqual(exportedMulti.activeLedgerId, 'l_trip');
assert.strictEqual(exportedMulti.ledgers.find(l => l.id === 'l_trip').budget, 260000);
assert.strictEqual(exportedMulti.ledgers.find(l => l.id === 'l_daily').meta.catBudgets.food, 9999);
assert.ok(exportedMulti.ledgers.find(l => l.id === 'l_trip').meta.customCats.expense.some(c => c.id === 'c_school'));
assert.strictEqual(exportedMulti.ledgers.find(l => l.id === 'l_daily').records.find(r => r.id === 'rec_a').split.mode, 'exact');
assert.strictEqual(JSON.stringify(exportedMulti).includes('secret-api-token'), false);
assert.strictEqual(JSON.stringify(exportedMulti).includes('dav.example.com'), false);

// 导出文件重新导入后：多账本、AA 分账、分类与预算仍完整
resetBackupState();
backupSandbox.mergeBackupObject(JSON.parse(JSON.stringify(exportedMulti)));
assert.strictEqual(backupSandbox.state.ledgers.length, 2);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_trip');
assert.strictEqual(backupSandbox.state.budget, 260000);
assert.strictEqual(backupSandbox.state.meta.catBudgets.c_school, 65000);
assert.strictEqual(backupSandbox.state.meta.settlements[0].amount, 450);
assert.strictEqual(backupSandbox.state.records[0].id, 'rec_b');
const reimportDaily = backupSandbox.state.ledgers.find(l => l.id === 'l_daily');
assert.strictEqual(reimportDaily.budget, 777700);
assert.strictEqual(reimportDaily.meta.catBudgets.food, 9999);
assert.strictEqual(reimportDaily.records.find(r => r.id === 'rec_a').split.exact.m_a, 7000);

// 6.2 旧版单账本备份：已有预算/分类预算也要从备份恢复
resetBackupState();
backupSandbox.state.budget = 100000;
backupSandbox.state.meta.catBudgets = { food: 5000 };
vm.runInContext('syncActiveLedgerSnapshot();', backupSandbox);
backupSandbox.mergeBackupObject({
  records: [{ id: 'legacy_1', type: 'expense', amount: 800, cat: 'other', date: '2026-12-01' }],
  budget: 88800,
  customCats: { expense: [{ id: 'c_legacy', name: '旧分类恢复', icon: '🏷️', color: '#555555' }], income: [] },
  meta: { catBudgets: { food: 7777, other: 6000 } }
});
assert.strictEqual(backupSandbox.state.budget, 88800);
assert.strictEqual(backupSandbox.state.meta.catBudgets.food, 7777);
assert.strictEqual(backupSandbox.state.meta.catBudgets.other, 6000);
assert.ok(backupSandbox.state.meta.customCats.expense.some(c => c.id === 'c_legacy' && c.name === '旧分类恢复'));
assert.strictEqual(backupSandbox.state.ledgers[0].budget, 88800);

// 7. 保存失败回归测试：新增/编辑/删除在 save() 返回 false 时必须回滚，不能提示成功。
const saveSandbox = {};
vm.createContext(saveSandbox);
vm.runInContext([
  extractConst(appScript, 'own'),
  extractConst(appScript, 'uid'),
  extractConst(appScript, 'isPayId'),
  extractConst(appScript, 'MAX_CENTS'),
  extractFunction(appScript, 'validRecordTs'),
  extractFunction(appScript, 'recordUpdatedAt'),
  extractFunction(appScript, 'touchRecord'),
  extractConst(appScript, 'SAFE_ID_RE'),
  extractFunction(appScript, 'normImportId'),
  extractFunction(appScript, 'sanitizeRecordTombstoneItem'),
  extractFunction(appScript, 'sanitizeRecordTombstonesValue'),
  extractFunction(appScript, 'addRecordTombstone'),
  extractFunction(appScript, 'removeRecordTombstone'),
  'const PAY_MAP = { wechat:{}, alipay:{}, bankcard:{}, cash:{}, other:{} };',
  extractFunction(appScript, 'parseTags'),
  extractFunction(appScript, 'deepClone'),
  extractFunction(appScript, 'refreshToolPageIfOpen'),
  extractFunction(appScript, 'saveAdd'),
  extractFunction(appScript, 'deleteRecord'),
].join('\n'), saveSandbox);

saveSandbox.saveCalls = [];
saveSandbox.toasts = [];
saveSandbox.closed = 0;
saveSandbox.rendered = 0;
saveSandbox.renderedAdd = 0;
saveSandbox.renderedTool = 0;
saveSandbox.failSave = false;
saveSandbox.closeAddSheet = function(){ saveSandbox.closed++; saveSandbox.addState = null; };
saveSandbox.renderAddSheet = function(){ saveSandbox.renderedAdd++; };
saveSandbox.render = function(){ saveSandbox.rendered++; };
saveSandbox.renderToolPage = function(){ saveSandbox.renderedTool++; };
saveSandbox.$ = function(){ return null; };
saveSandbox.toast = function(msg){ saveSandbox.toasts.push(String(msg)); };
saveSandbox.save = function(opts){
  saveSandbox.saveCalls.push(!!(opts && opts.silent));
  return !saveSandbox.failSave;
};
saveSandbox.syncActiveLedgerSnapshot = function(){};
saveSandbox.ymd = function(){ return '2026-12-28'; };
saveSandbox.hm = function(){ return '12:00'; };
saveSandbox.parseYmd = function(s){ const a = String(s).split('-').map(Number); return new Date(a[0], (a[1] || 1) - 1, a[2] || 1); };
saveSandbox.sameCard = function(a, b){ return String(a || '').trim() === String(b || '').trim(); };
saveSandbox.rememberCard = function(){};
saveSandbox.recFingerprint = function(){ return 'fp'; };
saveSandbox.findDuplicateRecord = function(){ return null; };
saveSandbox.dupMatchLabel = function(){ return ''; };
saveSandbox.confirm = function(){ return true; };
saveSandbox.catExists = function(){ return true; };
saveSandbox.aaBuildSplitForAdd = function(){ return null; };
saveSandbox.ui = {};

function resetSaveState() {
  saveSandbox.state = {
    activeLedgerId: 'l_daily',
    records: [],
    budget: 0,
    meta: { cards: [], lastPay: 'wechat', lastPayAcct: '零钱', deletedRecords: [] },
    ledgers: []
  };
  saveSandbox.addState = null;
  saveSandbox.saveCalls = [];
  saveSandbox.toasts = [];
  saveSandbox.closed = 0;
  saveSandbox.rendered = 0;
  saveSandbox.renderedAdd = 0;
  saveSandbox.renderedTool = 0;
  saveSandbox.failSave = false;
}

// 7.1 新增记录保存失败：不落库、不关闭添加页、不提示成功
resetSaveState();
saveSandbox.failSave = true;
saveSandbox.addState = { type: 'expense', amtStr: '12.5', date: '2026-12-28', time: '12:00', cat: 'food', note: '午饭', remark: '', pay: 'wechat', payAcct: '零钱' };
saveSandbox.saveAdd();
assert.strictEqual(saveSandbox.state.records.length, 0);
assert(saveSandbox.addState, '保存失败后添加页应保持打开');
assert.strictEqual(saveSandbox.closed, 0);
assert(saveSandbox.toasts.some(function(t){ return t.includes('保存失败'); }));
assert.strictEqual(saveSandbox.toasts.some(function(t){ return t.includes('已记一笔'); }), false);
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.meta)), { cards: [], lastPay: 'wechat', lastPayAcct: '零钱', deletedRecords: [] });

// 保存恢复后同一份表单可以正常提交
saveSandbox.failSave = false;
saveSandbox.saveAdd();
assert.strictEqual(saveSandbox.state.records.length, 1);
assert.strictEqual(saveSandbox.state.records[0].amount, 1250);
assert(saveSandbox.state.records[0].updatedAt > 0, 'saveAdd 新增应打 updatedAt');
assert.strictEqual(saveSandbox.state.records[0].note, '午饭');
assert.strictEqual(saveSandbox.addState, null);
assert(saveSandbox.toasts.some(function(t){ return t.includes('已记一笔'); }));
assert.strictEqual(saveSandbox.saveCalls.every(function(silent){ return silent === true; }), true);

// 7.2 编辑记录保存失败：原记录（含 AA 分账）、卡片与支付偏好原样恢复
resetSaveState();
saveSandbox.state.records.push({ id: 'e1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01', time: '12:00', note: '旧', pay: 'wechat', payAcct: '零钱', source: 'manual', split: { payer: 'me', participants: ['me', 'm_1'], mode: 'equal' } });
saveSandbox.state.meta.cards = ['旧卡'];
saveSandbox.failSave = true;
saveSandbox.addState = { id: 'e1', type: 'expense', amtStr: '99.99', date: '2026-12-02', time: '13:00', cat: 'food', note: '新', remark: '变化', pay: 'alipay', payAcct: '余额' };
saveSandbox.saveAdd();
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.records[0])), { id: 'e1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01', time: '12:00', note: '旧', pay: 'wechat', payAcct: '零钱', source: 'manual', split: { payer: 'me', participants: ['me', 'm_1'], mode: 'equal' } });
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.meta.cards)), ['旧卡']);
assert.strictEqual(saveSandbox.state.meta.lastPay, 'wechat');
assert.strictEqual(saveSandbox.state.meta.lastPayAcct, '零钱');
assert(saveSandbox.addState, '保存失败后编辑页应保持打开');
assert(saveSandbox.toasts.some(function(t){ return t.includes('保存失败'); }));
assert.strictEqual(saveSandbox.toasts.some(function(t){ return t.includes('已更新'); }), false);

// 7.3 删除记录保存失败：记录放回原位、回收站不变、不提示已移入
resetSaveState();
saveSandbox.state.records.push({ id: 'd1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01', time: '12:00', note: '保留', pay: 'wechat', payAcct: '零钱', source: 'manual' });
saveSandbox.failSave = true;
saveSandbox.deleteRecord('d1');
assert.strictEqual(saveSandbox.state.records.length, 1);
assert.strictEqual(saveSandbox.state.records[0].id, 'd1');
assert.strictEqual(saveSandbox.state.meta.deletedRecords.length, 0);
assert(saveSandbox.toasts.some(function(t){ return t.includes('删除失败'); }));
assert.strictEqual(saveSandbox.toasts.some(function(t){ return t.includes('已移入回收站'); }), false);

// 保存恢复后删除正常进入回收站
saveSandbox.failSave = false;
saveSandbox.deleteRecord('d1');
assert.strictEqual(saveSandbox.state.records.length, 0);
assert.strictEqual(saveSandbox.state.meta.deletedRecords.length, 1);
assert.strictEqual(saveSandbox.state.meta.deletedRecords[0].record.id, 'd1');
assert.strictEqual(saveSandbox.state.meta.recordTombstones.length, 1, 'deleteRecord 应写墓碑');
assert.strictEqual(saveSandbox.state.meta.recordTombstones[0].id, 'd1');
assert(saveSandbox.toasts.some(function(t){ return t.includes('已移入回收站'); }));

// 8. 本地 API 运行时：非法日期拒绝、账单增删、保存失败回滚、批量请求不丢单/不重复 ID
const apiRuntime = {};
vm.createContext(apiRuntime);
vm.runInContext([
  extractConst(appScript, 'own'),
  extractConst(appScript, 'isPayId'),
  extractConst(appScript, 'MAX_CENTS'),
  extractFunction(appScript, 'validRecordTs'),
  extractFunction(appScript, 'recordUpdatedAt'),
  extractFunction(appScript, 'touchRecord'),
  extractConst(appScript, 'SAFE_ID_RE'),
  extractFunction(appScript, 'normImportId'),
  extractFunction(appScript, 'sanitizeRecordTombstoneItem'),
  extractFunction(appScript, 'sanitizeRecordTombstonesValue'),
  extractFunction(appScript, 'addRecordTombstone'),
  extractFunction(appScript, 'removeRecordTombstone'),
  'const PAY_MAP = { wechat:{}, alipay:{}, bankcard:{}, cash:{}, other:{} };',
  extractFunction(appScript, 'isValidImportDate'),
  extractFunction(appScript, 'cleanImportText'),
  extractFunction(appScript, 'parseTags'),
  extractFunction(appScript, 'recordTags'),
  extractFunction(appScript, 'deepClone'),
  extractFunction(appScript, 'apiYuanToCents'),
  extractFunction(appScript, 'apiParseQuery'),
  extractFunction(appScript, 'apiIsValidMonth'),
  extractFunction(appScript, 'apiRecordOut'),
  extractFunction(appScript, 'apiRunTool'),
  extractFunction(appScript, 'apiHandleRequest'),
  extractFunction(appScript, 'restoreStateSnapshot'),
  extractFunction(appScript, 'recycleLedgerId'),
  extractFunction(appScript, 'recycleRecordById')
].join('\n'), apiRuntime);
apiRuntime.catById = function(t, id){ return { id: id, name: id }; };
apiRuntime.catExists = function(){ return true; };
apiRuntime.guessCategory = function(){ return 'other'; };
apiRuntime.ymd = function(d){ return '2026-12-28'; };
apiRuntime.hm = function(){ return '12:00'; };
apiRuntime.monthKeyOf = function(){ return '2026-12'; };
apiRuntime.uidSeq = 0;
apiRuntime.uid = function(){ return 'api_rec_' + (++apiRuntime.uidSeq); };
apiRuntime.recFingerprint = function(){ return 'fp'; };
apiRuntime.saveCalls = 0;
apiRuntime.failSave = false;
apiRuntime.savedJson = '';
apiRuntime.renderCalls = 0;
apiRuntime.save = function(opts){
  apiRuntime.saveCalls++;
  if (apiRuntime.failSave) return false;
  apiRuntime.savedJson = JSON.stringify(apiRuntime.state);
  return true;
};
apiRuntime.render = function(){ apiRuntime.renderCalls++; };
function resetApiState() {
  apiRuntime.state = { activeLedgerId: 'l_daily', records: [], budget: 0, meta: { cards: [], lastPay: 'wechat', lastPayAcct: '', deletedRecords: [] }, ledgers: [{ id: 'l_daily', name: '日常账本', icon: '🏠', template: 'daily', records: [], budget: 0, meta: {} }] };
  apiRuntime.uidSeq = 0;
  apiRuntime.saveCalls = 0;
  apiRuntime.failSave = false;
  apiRuntime.savedJson = '';
  apiRuntime.renderCalls = 0;
}
function apiJsonReq(method, p, query, body) {
  const res = apiRuntime.apiHandleRequest(method, p, query || '', body ? JSON.stringify(body) : '');
  return JSON.parse(JSON.stringify(res));
}

// 8.1 非法日期/时间/月份必须直接拒绝，不能静默改成今天或本月
resetApiState();
let apiRes = apiJsonReq('POST', '/api/records', '', { amount: 12.5, date: '2026-02-30', note: '非法日期' });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_date');
assert.strictEqual(apiRuntime.state.records.length, 0);
assert.strictEqual(apiRuntime.saveCalls, 0);
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 12.5, date: '2026-13-01' });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_date');
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 12.5, date: '2024-02-29', time: '25:00' });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_time');
apiRes = apiJsonReq('GET', '/api/summary', 'month=2026-13');
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_month');
apiRes = apiJsonReq('GET', '/api/records', 'month=2026-00');
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_month');
apiRes = apiJsonReq('GET', '/api/compare', 'a=2026-13&b=2026-12');
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'invalid_month');
assert.strictEqual(apiRuntime.state.records.length, 0);
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 12.5, date: '2024-02-29', note: '合法闰日' });
assert.strictEqual(apiRes.ok, true);
assert.strictEqual(apiRuntime.state.records.length, 1);
assert.strictEqual(apiRuntime.state.records[0].date, '2024-02-29');

// 8.2 API 新增/删除账单与保存失败回滚
resetApiState();
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 10, date: '2026-12-01', note: '第一笔' });
assert.strictEqual(apiRes.ok, true);
const apiId1 = apiRes.data.id;
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 20.5, date: '2026-12-02', note: '第二笔' });
assert.strictEqual(apiRes.ok, true);
const apiId2 = apiRes.data.id;
assert.notStrictEqual(apiId1, apiId2);
assert.strictEqual(apiRuntime.state.records.length, 2);
assert.strictEqual(apiRuntime.state.records[1].amount, 2050);
assert(apiRuntime.state.records[0].updatedAt > 0, 'API 新增应打 updatedAt');

apiRuntime.failSave = true;
apiRes = apiJsonReq('POST', '/api/records', '', { amount: 30, date: '2026-12-03' });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'save_failed');
assert.strictEqual(apiRuntime.state.records.length, 2);
const budgetBeforeFail = apiRuntime.state.budget;
apiRes = apiJsonReq('POST', '/api/budget', '', { amount: 888 });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'save_failed');
assert.strictEqual(apiRuntime.state.budget, budgetBeforeFail);
apiRes = apiJsonReq('POST', '/api/records/delete', '', { id: apiId1 });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'save_failed');
assert.strictEqual(apiRuntime.state.records.length, 2);
assert.strictEqual(apiRuntime.state.meta.deletedRecords.length, 0);

apiRuntime.failSave = false;
apiRes = apiJsonReq('POST', '/api/records/delete', '', { id: apiId1 });
assert.strictEqual(apiRes.ok, true);
assert.strictEqual(apiRes.data.movedToRecycleBin, true);
assert.strictEqual(apiRuntime.state.records.length, 1);
assert.strictEqual(apiRuntime.state.records[0].id, apiId2);
assert.strictEqual(apiRuntime.state.meta.deletedRecords.length, 1);
assert.strictEqual(apiRuntime.state.meta.deletedRecords[0].record.id, apiId1);
assert.strictEqual(apiRuntime.state.meta.recordTombstones.length, 1, 'API 删除（recycle）应写墓碑');
apiRes = apiJsonReq('POST', '/api/records/delete', '', { id: apiId1 });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.status, 404);
assert.strictEqual(apiRes.error, 'not_found');

apiRes = apiJsonReq('POST', '/api/budget', '', { amount: 500 });
assert.strictEqual(apiRes.ok, true);
assert.strictEqual(apiRuntime.state.budget, 50000);
apiRuntime.failSave = true;
apiRes = apiJsonReq('POST', '/api/budget', '', { amount: 800 });
assert.strictEqual(apiRes.ok, false);
assert.strictEqual(apiRes.error, 'save_failed');
assert.strictEqual(apiRuntime.state.budget, 50000);

// 8.3 API 批量突发请求 + 交叉删除：ID 全部唯一、记录与回收站不丢单
resetApiState();
const burstIds = [];
for (let i = 0; i < 120; i++) {
  apiRes = apiJsonReq('POST', '/api/records', '', { amount: i + 1, date: '2026-12-15', note: 'burst_' + i });
  assert.strictEqual(apiRes.ok, true);
  burstIds.push(apiRes.data.id);
}
assert.strictEqual(new Set(burstIds).size, 120);
assert.strictEqual(apiRuntime.state.records.length, 120);
assert.strictEqual(apiRuntime.saveCalls, 120);
assert.strictEqual(JSON.parse(apiRuntime.savedJson).records.length, 120);
let burstDeleted = 0;
for (let i = 0; i < burstIds.length; i += 3) {
  apiRes = apiJsonReq('POST', '/api/records/delete', '', { id: burstIds[i] });
  assert.strictEqual(apiRes.ok, true);
  burstDeleted++;
}
assert.strictEqual(apiRuntime.state.records.length, 120 - burstDeleted);
assert.strictEqual(apiRuntime.state.meta.deletedRecords.length, burstDeleted);
assert.strictEqual(new Set(apiRuntime.state.records.map(r => r.id)).size, 120 - burstDeleted);
assert.strictEqual(JSON.parse(apiRuntime.savedJson).records.length, 120 - burstDeleted);
assert.strictEqual(JSON.parse(apiRuntime.savedJson).meta.deletedRecords.length, burstDeleted);

// 8.4 API Token 原生生成/存储：JS 不生成、不回读、不传明文给 startLocalApi
const tokenSandbox = { state: { meta: {} }, toasts: [] };
let nativeStartCalls = 0;
let lastStartedToken = null;
let nativeStoredToken = '';
let nativeRegenCalls = 0;
vm.createContext(tokenSandbox);
vm.runInContext('window = globalThis;', tokenSandbox);
tokenSandbox.apiRuntime = { running: false, port: 0 };
tokenSandbox.confirm = function(){ return true; };
tokenSandbox.LizhiNative = {
  localApiStatus: function(){ return '{"running":false}'; },
  stopLocalApi: function(){},
  startLocalApi: function(port, token){ nativeStartCalls++; lastStartedToken = token; return '{"ok":true}'; },
  hasNamedSecret: function(name){ return name === 'local_api_token' && !!nativeStoredToken; },
  clearNamedSecret: function(name){ if (name === 'local_api_token') nativeStoredToken = ''; return true; },
  regenerateLocalApiToken: function(){
    nativeRegenCalls++;
    nativeStoredToken = 'a'.repeat(64);
    return nativeStoredToken;
  }
};
tokenSandbox.localStorage = (function(){ const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), _map: m }; })();
tokenSandbox.save = function(){ return true; };
tokenSandbox.renderToolPage = function(){};
tokenSandbox.render = function(){};
tokenSandbox.toast = function(msg){ tokenSandbox.toasts.push(msg); };
vm.runInContext([
  extractConst(appScript, 'GLOBAL_API_CFG_KEY'),
  'var globalApiCfgCache = null; var globalApiCfgDirty = false; var apiCfgMigratedLegacy = false; var legacyApiTokenPending = ""; var apiSessionToken = "";',
  extractFunction(appScript, 'sanitizeApiCfgValue'),
  extractFunction(appScript, 'legacyApiTokenValue'),
  extractFunction(appScript, 'readGlobalApiCfgRaw'),
  extractFunction(appScript, 'readGlobalApiCfg'),
  extractFunction(appScript, 'persistGlobalApiCfg'),
  extractFunction(appScript, 'clearGlobalApiCfg'),
  extractFunction(appScript, 'globalApiCfg'),
  extractFunction(appScript, 'nativeSecretBridge'),
  extractFunction(appScript, 'migrateLegacyApiTokenToNative'),
  extractFunction(appScript, 'apiNative'),
  extractFunction(appScript, 'apiCfg'),
  extractFunction(appScript, 'apiStopServer'),
  extractFunction(appScript, 'apiHasStoredToken'),
  extractFunction(appScript, 'apiRegenerateTokenNative'),
  extractFunction(appScript, 'apiClearStoredToken'),
  extractFunction(appScript, 'apiStartServer'),
  extractFunction(appScript, 'apiRegenToken')
].join('\n'), tokenSandbox);

// 首次开启：原生生成并一次性暂存展示，startLocalApi 只收到空 token；
// 全局配置与账本 meta 都不存 Token 明文
let tokenStart = JSON.parse(JSON.stringify(tokenSandbox.apiStartServer()));
assert.strictEqual(tokenStart.ok, true);
assert.strictEqual(nativeRegenCalls, 1, 'first start must generate token natively');
assert.strictEqual(lastStartedToken, '', 'JS must not pass token plaintext to startLocalApi');
assert.strictEqual(tokenSandbox.state.meta.api, undefined, 'API 配置不应再存账本 meta');
assert.strictEqual(tokenSandbox.apiCfg().token, undefined, '全局配置不应含 Token 字段');
assert(!String(tokenSandbox.localStorage._map.get('lizi_local_api_v1') || '').includes('a'.repeat(64)), '全局 key 不应含 Token 明文');
assert.strictEqual(vm.runInContext('apiSessionToken', tokenSandbox), 'a'.repeat(64));
// 已有 Token：不再生成，直接原生取用
tokenStart = JSON.parse(JSON.stringify(tokenSandbox.apiStartServer()));
assert.strictEqual(tokenStart.ok, true);
assert.strictEqual(nativeRegenCalls, 1, 'existing stored token must not be regenerated on start');
assert.strictEqual(lastStartedToken, '');
// 重新生成：原生轮换，state/全局配置仍无明文
tokenSandbox.apiCfg().enabled = true;
tokenSandbox.apiRegenToken();
assert.strictEqual(nativeRegenCalls, 2);
assert.strictEqual(tokenSandbox.state.meta.api, undefined);
assert.strictEqual(tokenSandbox.apiCfg().token, undefined);
assert(tokenSandbox.toasts.some(function(t){ return t.includes('仅本次显示'); }));
// 清空数据保存成功后清原生 Token：Keystore 与会话展示值一并清除
assert.strictEqual(tokenSandbox.apiClearStoredToken(), true);
assert.strictEqual(nativeStoredToken, '', 'clear must remove native token');
assert.strictEqual(vm.runInContext('apiSessionToken', tokenSandbox), '');
// 重新生成后重启失败：禁用配置并明确提示服务未重启
tokenSandbox.LizhiNative.startLocalApi = function(){ return '{"ok":false,"error":"port_in_use"}'; };
tokenSandbox.apiCfg().enabled = true;
tokenSandbox.apiRegenToken();
assert.strictEqual(tokenSandbox.apiCfg().enabled, false, 'restart failure must disable cfg');
assert(tokenSandbox.toasts.some(function(t){ return t.includes('服务未重启'); }));
// 原生生成失败：拒绝启动，不降级 JS 生成
nativeStoredToken = '';
tokenSandbox.LizhiNative.regenerateLocalApiToken = function(){ return ''; };
const startsBefore = nativeStartCalls;
tokenStart = JSON.parse(JSON.stringify(tokenSandbox.apiStartServer()));
assert.strictEqual(tokenStart.ok, false);
assert.strictEqual(tokenStart.error, 'token_unavailable');
assert.strictEqual(nativeStartCalls, startsBefore, 'must not start server without token');

// 8.5 多来源汇率同步：响应转换、24 小时过期、失败回退、手动/自动双数据互不覆盖
const fxSandbox = { state: { meta: { fxRates: { USD: 7.2 }, fxAutoRates: { EUR: 7.8 }, fxMode: 'manual', fxAutoSync: false, fxRateDate: '', fxSyncAt: 0, fxSource: '' } }, toasts: [], ui: { tool: 'other' } };
fxSandbox.window = fxSandbox;
let fxFakeTimers = [];
fxSandbox.setTimeout = function(fn){ fxFakeTimers.push(fn); return fxFakeTimers.length; };
fxSandbox.clearTimeout = function(id){ if (id > 0) fxFakeTimers[id - 1] = null; };
vm.createContext(fxSandbox);
vm.runInContext([
  extractConst(appScript, 'FX_API_SOURCE'),
  extractConst(appScript, 'FX_PROVIDERS'),
  extractConst(appScript, 'FX_FIAT_CODES'),
  extractConst(appScript, 'FX_SYNC_INTERVAL_MS'),
  extractConst(appScript, 'FX_SYNC_CHECK_MS'),
  extractConst(appScript, 'FX_PRESET'),
  'let fxSyncPending = false; let fxSyncWaiter = null; let fxSyncTimeout = null; let fxSyncSeq = 0;',
  'let toolState = { fxCode: "" }; let fxMaybeAutoSyncCalls = 0; let fxMaybeAutoSync = function(){ fxMaybeAutoSyncCalls++; };',
  extractFunction(appScript, 'sanitizeFxRatesValue'),
  extractFunction(appScript, 'fxManualRates'),
  extractFunction(appScript, 'fxAutoRates'),
  extractFunction(appScript, 'fxHasAutoRates'),
  extractFunction(appScript, 'fxActiveMode'),
  extractFunction(appScript, 'fxRates'),
  extractFunction(appScript, 'fxNative'),
  extractFunction(appScript, 'fxProviderName'),
  extractFunction(appScript, 'fxSyncExpired'),
  extractFunction(appScript, 'fxPayloadData'),
  extractFunction(appScript, 'fxRatesFromCnyMap'),
  extractFunction(appScript, 'fxParseProviderPayload'),
  extractFunction(appScript, 'fxParseFrankfurterPayload'),
  extractFunction(appScript, 'fxApplySyncResult'),
  extractFunction(appScript, 'fxSyncFinishFailure'),
  extractFunction(appScript, 'fxSyncAttempt'),
  extractFunction(appScript, 'fxSyncNow'),
  extractFunction(appScript, 'fxSetMode'),
  extractFunction(appScript, 'fxToggleAutoSync'),
  extractFunction(appScript, 'fxAddRateFromForm'),
  extractFunction(appScript, 'fxDelRate'),
  extractFunction(appScript, 'fxLoadPreset')
].join('\n'), fxSandbox);
const fxRespStart = appScript.indexOf('window.__liziFxResponse = function(reqId){');
assert(fxRespStart >= 0, 'window.__liziFxResponse assignment not found');
let fxRespDepth = 0, fxRespStarted = false, fxRespEnd = -1;
for (let i = fxRespStart; i < appScript.length; i++) {
  if (appScript[i] === '{') { fxRespDepth++; fxRespStarted = true; }
  else if (appScript[i] === '}') {
    fxRespDepth--;
    if (fxRespStarted && fxRespDepth === 0) { fxRespEnd = i + 1; break; }
  }
}
assert(fxRespEnd > fxRespStart, 'window.__liziFxResponse body not closed');
vm.runInContext(appScript.slice(fxRespStart, fxRespEnd) + ';', fxSandbox);
let fxSaveResult = true;
fxSandbox.save = function(){ return fxSaveResult; };
fxSandbox.render = function(){};
fxSandbox.renderToolPage = function(){};
fxSandbox.toast = function(msg){ fxSandbox.toasts.push(msg); };
fxSandbox.own = function(obj, key){ return Object.prototype.hasOwnProperty.call(obj, key); };
fxSandbox.__els = {};
fxSandbox.$ = function(sel){ return fxSandbox.__els[sel] || null; };
const fxNow = 1798400000000;
const parsedFx = fxSandbox.fxParseFrankfurterPayload({
  ok: true, status: 200,
  body: JSON.stringify({ base: 'CNY', date: '2026-12-28', rates: { USD: 0.15, EUR: 0.2, CNY: 1, BAD: 'x' } })
}, fxNow);
assert.strictEqual(parsedFx.rates.USD, 6.666667);
assert.strictEqual(parsedFx.rates.EUR, 5);
assert.strictEqual(parsedFx.rates.CNY, undefined);
assert.strictEqual(parsedFx.rates.BAD, undefined);
assert.strictEqual(parsedFx.date, '2026-12-28');
assert.strictEqual(parsedFx.fetchedAt, fxNow);
assert(parsedFx.source.indexOf('Frankfurter') >= 0);
assert.throws(function(){ fxSandbox.fxParseFrankfurterPayload('{bad json'); }, /格式错误/);
assert.throws(function(){ fxSandbox.fxParseFrankfurterPayload({ ok: false, error: 'network down' }); }, /network down/);
assert.throws(function(){ fxSandbox.fxParseFrankfurterPayload({ ok: true, status: 503, body: '{}' }); }, /503/);
assert.throws(function(){ fxSandbox.fxParseFrankfurterPayload({ ok: true, status: 200, body: JSON.stringify({ base: 'USD', rates: { EUR: 1 } }) }); }, /CNY/);
assert.throws(function(){ fxSandbox.fxParseFrankfurterPayload({ ok: true, status: 200, body: JSON.stringify({ base: 'CNY', rates: { USD: 0 } }) }); }, /为空/);
assert.strictEqual(fxSandbox.fxActiveMode(), 'manual');
assert.strictEqual(fxSandbox.fxRates().USD, 7.2);
fxSandbox.state.meta.fxMode = 'auto';
assert.strictEqual(fxSandbox.fxActiveMode(), 'auto');
assert.strictEqual(fxSandbox.fxRates().EUR, 7.8);
fxSandbox.state.meta.fxSyncAt = fxNow;
assert.strictEqual(fxSandbox.fxSyncExpired(fxNow + 23 * 3600 * 1000), false);
assert.strictEqual(fxSandbox.fxSyncExpired(fxNow + 24 * 3600 * 1000), true);
assert.throws(function(){ fxSandbox.fxApplySyncResult({ rates: {}, fetchedAt: fxNow }, true); }, /为空/);
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.EUR, 7.8, 'failed sync must keep old auto rates');
assert.strictEqual(fxSandbox.state.meta.fxMode, 'auto');
fxSandbox.state.meta.fxMode = 'manual';
fxSandbox.state.meta.fxRates = { USD: 7.2 };
fxSandbox.fxApplySyncResult(parsedFx, true);
assert.strictEqual(fxSandbox.state.meta.fxMode, 'auto');
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.USD, 6.666667);
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2, 'auto sync must not overwrite manual rates');
assert.strictEqual(fxSandbox.state.meta.fxRateDate, '2026-12-28');
assert.strictEqual(fxSandbox.state.meta.fxSyncAt, fxNow);
assert(fxSandbox.state.meta.fxSource.indexOf('Frankfurter') >= 0);

const parsedEr = fxSandbox.fxParseProviderPayload('erapi', {
  ok: true, status: 200, provider: 'erapi',
  body: JSON.stringify({ result: 'success', base_code: 'CNY', time_last_update_unix: 1798416151, rates: { USD: 0.149573, EUR: 0.139825 } })
}, fxNow);
assert.strictEqual(parsedEr.rates.USD, Math.round((1 / 0.149573) * 1000000) / 1000000);
assert.strictEqual(parsedEr.rates.EUR, Math.round((1 / 0.139825) * 1000000) / 1000000);
assert.strictEqual(parsedEr.date, '2026-12-28');
assert(parsedEr.source.indexOf('ExchangeRate-API') >= 0);
assert.throws(function(){ fxSandbox.fxParseProviderPayload('erapi', { ok: true, status: 200, body: JSON.stringify({ result: 'error', base_code: 'CNY' }) }, fxNow); }, /返回失败/);
const parsedCur = fxSandbox.fxParseProviderPayload('currencyapi_cdn', {
  ok: true, status: 200,
  body: JSON.stringify({ date: '2026-12-28', cny: { usd: 0.14959434, eur: 0.14, btc: 0.000001, xau: 0.0001, '1inch': 1 } })
}, fxNow);
assert.strictEqual(parsedCur.rates.USD, Math.round((1 / 0.14959434) * 1000000) / 1000000);
assert.strictEqual(parsedCur.rates.EUR, Math.round((1 / 0.14) * 1000000) / 1000000);
assert.strictEqual(parsedCur.rates.BTC, undefined);
assert.strictEqual(parsedCur.rates.XAU, undefined);
assert.strictEqual(parsedCur.rates['1INCH'], undefined);
assert.strictEqual(parsedCur.date, '2026-12-28');
assert(parsedCur.source.indexOf('jsDelivr') >= 0);

let fxProviderCalls = [];
let fxLastReqId = '';
let fxNativeResponse = '';
fxSandbox.LizhiNative = {
  fxRatesAsync: function(reqId, provider){ fxProviderCalls.push(provider); fxLastReqId = reqId; },
  takeFxResponse: function(reqId){ return fxNativeResponse; }
};
fxSandbox.state.meta = { fxRates: { USD: 7.2 }, fxAutoRates: { EUR: 7.8 }, fxMode: 'manual', fxAutoSync: false, fxRateDate: '2026-12-27', fxSyncAt: fxNow, fxSource: 'old' };
fxSandbox.toasts = [];
fxSandbox.fxSyncNow({ silent: false, switchToAuto: true });
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxProviderCalls)), ['frankfurter']);
fxNativeResponse = JSON.stringify({ ok: false, error: 'blocked' });
fxSandbox.__liziFxResponse(fxLastReqId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxProviderCalls)), ['frankfurter', 'erapi']);
fxSandbox.__liziFxResponse(fxLastReqId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxProviderCalls)), ['frankfurter', 'erapi', 'currencyapi']);
fxNativeResponse = JSON.stringify({ ok: true, status: 200, provider: 'currencyapi', body: JSON.stringify({ date: '2026-12-28', cny: { usd: 0.15 } }) });
fxSandbox.__liziFxResponse(fxLastReqId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxProviderCalls)), ['frankfurter', 'erapi', 'currencyapi']);
assert.strictEqual(fxSandbox.state.meta.fxMode, 'auto');
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.USD, 6.666667);
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2, 'fallback sync must not overwrite manual rates');
assert(fxSandbox.state.meta.fxSource.indexOf('currency-api') >= 0);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('汇率同步成功') >= 0; }));
const fxAutoBeforeFailure = JSON.stringify(fxSandbox.state.meta.fxAutoRates);
fxProviderCalls = [];
fxSandbox.toasts = [];
fxNativeResponse = JSON.stringify({ ok: false, error: 'blocked' });
fxSandbox.fxSyncNow({ silent: false, switchToAuto: false });
for (let i = 0; i < 4; i++) fxSandbox.__liziFxResponse(fxLastReqId);
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxProviderCalls)), ['frankfurter', 'erapi', 'currencyapi', 'currencyapi_cdn']);
assert.strictEqual(JSON.stringify(fxSandbox.state.meta.fxAutoRates), fxAutoBeforeFailure, 'all providers failing must keep old auto rates');
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2);
assert.strictEqual(vm.runInContext('fxSyncPending', fxSandbox), false);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('汇率同步失败') >= 0; }));

// 保存失败时回滚自动汇率/日期/来源/模式，手动汇率不变且不提示同步成功
fxSandbox.state.meta = { fxRates: { USD: 7.2 }, fxAutoRates: { EUR: 7.8 }, fxMode: 'manual', fxAutoSync: false, fxRateDate: '2026-12-27', fxSyncAt: fxNow, fxSource: 'old-source' };
fxSaveResult = false;
fxSandbox.toasts = [];
const fxSaveFailed = fxSandbox.fxApplySyncResult(parsedFx, true);
assert.strictEqual(fxSaveFailed, false);
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.EUR, 7.8);
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.USD, undefined);
assert.strictEqual(fxSandbox.state.meta.fxMode, 'manual');
assert.strictEqual(fxSandbox.state.meta.fxRateDate, '2026-12-27');
assert.strictEqual(fxSandbox.state.meta.fxSyncAt, fxNow);
assert.strictEqual(fxSandbox.state.meta.fxSource, 'old-source');
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('本地保存失败') >= 0; }));
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('汇率同步成功') >= 0; }));

fxProviderCalls = [];
fxSandbox.toasts = [];
fxSandbox.fxSyncNow({ silent: false, switchToAuto: true });
fxNativeResponse = JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ base: 'CNY', date: '2026-12-28', rates: { USD: 0.15 } }) });
fxSandbox.__liziFxResponse(fxLastReqId);
assert.strictEqual(fxSandbox.state.meta.fxAutoRates.EUR, 7.8);
assert.strictEqual(fxSandbox.state.meta.fxMode, 'manual');
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('本地保存失败') >= 0; }));
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('汇率同步成功') >= 0; }), 'save failure must not toast sync success');
fxSaveResult = true;

// 总超时 65 秒：超时清理状态、迟到的旧回调被忽略、可重新发起同步
fxSandbox.state.meta = { fxRates: { USD: 7.2 }, fxAutoRates: { JPY: 0.048 }, fxMode: 'manual', fxAutoSync: false, fxRateDate: '2026-12-27', fxSyncAt: fxNow, fxSource: 'old' };
fxProviderCalls = [];
fxSandbox.toasts = [];
fxFakeTimers = [];
fxSandbox.fxSyncNow({ silent: false, switchToAuto: true });
const fxTimeoutProvider = fxProviderCalls[fxProviderCalls.length - 1];
const fxTimeoutReqId = fxLastReqId;
const fxTimeoutFn = fxFakeTimers[fxFakeTimers.length - 1];
assert.strictEqual(fxTimeoutProvider, 'frankfurter');
assert.strictEqual(typeof fxTimeoutFn, 'function');
fxTimeoutFn();
assert.strictEqual(vm.runInContext('fxSyncPending', fxSandbox), false);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('超时') >= 0; }));
const fxOldAuto = JSON.stringify(fxSandbox.state.meta.fxAutoRates);
fxNativeResponse = JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ base: 'CNY', date: '2026-12-28', rates: { USD: 0.15 } }) });
fxSandbox.__liziFxResponse(fxTimeoutReqId);
assert.strictEqual(JSON.stringify(fxSandbox.state.meta.fxAutoRates), fxOldAuto);
assert.strictEqual(fxSandbox.state.meta.fxMode, 'manual');
fxProviderCalls = [];
fxSandbox.fxSyncNow({ silent: true, switchToAuto: false });
assert.strictEqual(fxProviderCalls.length, 1, 'timeout must allow a fresh sync request');
const fxRetryTimeout = fxFakeTimers[fxFakeTimers.length - 1];
if (typeof fxRetryTimeout === 'function') fxRetryTimeout();

// 手动汇率/设置保存失败：回滚内存与状态，不提示成功；保存成功后才提示
fxSandbox.state.meta = { fxRates: { USD: 7.2 }, fxAutoRates: { EUR: 7.8 }, fxMode: 'manual', fxAutoSync: false, fxRateDate: '', fxSyncAt: 0, fxSource: '' };
vm.runInContext('toolState = { fxCode: "USD" };', fxSandbox);
fxSandbox.__els['#fxCodeInput'] = { value: 'JPY' };
fxSandbox.__els['#fxRateInput'] = { value: '0.05' };
fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxAddRateFromForm();
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2);
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, undefined, 'failed manual save must not keep new rate in memory');
assert.strictEqual(vm.runInContext('toolState.fxCode', fxSandbox), 'USD', 'failed manual save must restore selected code');
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('手动汇率未保存') >= 0; }));
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('已保存手动汇率') >= 0; }), 'failed manual save must not toast success');
fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxAddRateFromForm();
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, 0.05);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('已保存手动汇率') >= 0; }));

// 更新已有汇率时保存失败必须恢复旧值，保存成功才提交新值
fxSandbox.__els['#fxCodeInput'] = { value: 'USD' };
fxSandbox.__els['#fxRateInput'] = { value: '7.5' };
fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxAddRateFromForm();
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.2, '更新保存失败必须恢复旧汇率');
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, 0.05, '更新失败不能影响其他币种');
assert.strictEqual(vm.runInContext('toolState.fxCode', fxSandbox), 'JPY', '更新失败不能改变当前选择');
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('已保存手动汇率') >= 0; }));
fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxAddRateFromForm();
assert.strictEqual(fxSandbox.state.meta.fxRates.USD, 7.5, '更新成功应保存新汇率');
assert.strictEqual(vm.runInContext('toolState.fxCode', fxSandbox), 'USD');

vm.runInContext('toolState = { fxCode: "JPY" };', fxSandbox);
fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxDelRate('JPY');
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, 0.05, 'failed manual delete must keep rate');
assert.strictEqual(vm.runInContext('toolState.fxCode', fxSandbox), 'JPY');
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('已删除手动汇率') >= 0; }));
fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxDelRate('JPY');
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, undefined);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('已删除手动汇率') >= 0; }));

fxSandbox.state.meta.fxRates = { USD: 7.5 };
fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxLoadPreset();
assert.deepStrictEqual(JSON.parse(JSON.stringify(fxSandbox.state.meta.fxRates)), { USD: 7.5 }, 'failed preset load must not change rates');
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('已载入示例手动汇率') >= 0; }));
fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxLoadPreset();
assert.strictEqual(fxSandbox.state.meta.fxRates.JPY, 0.048);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('已载入示例手动汇率') >= 0; }));

fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxSetMode('auto');
assert.strictEqual(fxSandbox.state.meta.fxMode, 'manual', 'failed mode switch must roll back');
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('已切换为自动汇率') >= 0; }));
fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxSetMode('auto');
assert.strictEqual(fxSandbox.state.meta.fxMode, 'auto');

fxSandbox.LizhiNative = { fxRatesAsync: function(){}, takeFxResponse: function(){} };
fxSandbox.state.meta.fxAutoSync = false;
fxSaveResult = false;
fxSandbox.toasts = [];
const autoSyncCallsBefore = vm.runInContext('fxMaybeAutoSyncCalls', fxSandbox);
fxSandbox.fxToggleAutoSync();
assert.strictEqual(fxSandbox.state.meta.fxAutoSync, false, 'failed enable must roll back');
assert.strictEqual(vm.runInContext('fxMaybeAutoSyncCalls', fxSandbox), autoSyncCallsBefore, 'failed enable must not trigger sync');
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('自动同步设置未保存') >= 0; }));
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('自动同步已开启') >= 0; }));

fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxToggleAutoSync();
assert.strictEqual(fxSandbox.state.meta.fxAutoSync, true);
assert.strictEqual(vm.runInContext('fxMaybeAutoSyncCalls', fxSandbox), autoSyncCallsBefore + 1, 'sync starts only after persistence succeeds');
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('自动同步已开启') >= 0; }));

fxSaveResult = false;
fxSandbox.toasts = [];
fxSandbox.fxToggleAutoSync();
assert.strictEqual(fxSandbox.state.meta.fxAutoSync, true, 'failed disable must roll back');
assert(!fxSandbox.toasts.some(function(t){ return t.indexOf('自动同步已关闭') >= 0; }));

fxSaveResult = true;
fxSandbox.toasts = [];
fxSandbox.fxToggleAutoSync();
assert.strictEqual(fxSandbox.state.meta.fxAutoSync, false);
assert(fxSandbox.toasts.some(function(t){ return t.indexOf('自动同步已关闭') >= 0; }));

// 8.7 全局背景设置：默认跟随系统、纯白/纯黑强制主题、跟随系统响应系统深浅色、持久化与失败回滚
const themeStore = {};
const themeToasts = [];
let themeRenderCount = 0;
let themeMeta = { content: '', setAttribute(k, v) { if (k === 'content') this.content = String(v); } };
const themeRoot = {
  attrs: {},
  style: {},
  setAttribute(k, v) { this.attrs[k] = String(v); },
  getAttribute(k) { return this.attrs[k]; }
};
let themeStorageFail = false;
const themeSandbox = {
  UI_BG_MODE_KEY: 'lizi_ui_bg_mode_v1',
  UI_BG_MODES: { follow: '跟随系统', white: '纯白', black: '纯黑' },
  localStorage: {
    getItem(k) { return Object.prototype.hasOwnProperty.call(themeStore, k) ? themeStore[k] : null; },
    setItem(k, v) { if (themeStorageFail) throw new Error('quota'); themeStore[k] = String(v); }
  },
  document: { documentElement: themeRoot, querySelector: () => themeMeta },
  toast: msg => themeToasts.push(msg),
  render: () => { themeRenderCount++; },
  window: {}
};
const nativeThemeCalls = [];
let nativeSystemDarkResult = null;
themeSandbox.window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
themeSandbox.window.LizhiNative = {
  isSystemDarkMode() { return nativeSystemDarkResult === true; },
  setAppTheme(dark) { nativeThemeCalls.push(dark); }
};
vm.createContext(themeSandbox);
vm.runInContext([
  extractConst(appScript, 'UI_BG_MODE_KEY'),
  extractConst(appScript, 'UI_BG_MODES'),
  extractFunction(appScript, 'uiBgMode'),
  extractFunction(appScript, 'uiSystemDark'),
  extractFunction(appScript, 'uiResolveTheme'),
  extractFunction(appScript, 'applyUiTheme'),
  extractFunction(appScript, 'uiSetBgMode')
].join('\n'), themeSandbox);

assert.strictEqual(themeSandbox.uiBgMode(), 'follow', '未设置时默认跟随系统');
themeStore.lizi_ui_bg_mode_v1 = 'bogus';
assert.strictEqual(themeSandbox.uiBgMode(), 'follow', '非法存储值回退跟随系统');
delete themeStore.lizi_ui_bg_mode_v1;
assert.strictEqual(themeSandbox.uiResolveTheme('follow', true), 'dark');
assert.strictEqual(themeSandbox.uiResolveTheme('follow', false), 'light');
assert.strictEqual(themeSandbox.uiResolveTheme('white', true), 'light', '纯白不受系统深色影响');
assert.strictEqual(themeSandbox.uiResolveTheme('black', false), 'dark', '纯黑不受系统浅色影响');

assert.strictEqual(themeSandbox.uiSetBgMode('white'), true);
assert.strictEqual(themeStore.lizi_ui_bg_mode_v1, 'white');
assert.strictEqual(themeRoot.attrs['data-bg-mode'], 'white');
assert.strictEqual(themeRoot.attrs['data-theme'], 'light');
assert.strictEqual(themeRoot.style.colorScheme, 'light');
assert.strictEqual(themeMeta.content, '#FFFFFF');
assert.deepStrictEqual(nativeThemeCalls, [false]);
assert.strictEqual(themeRenderCount, 1);
assert(themeToasts.some(t => t.indexOf('纯白') >= 0));

assert.strictEqual(themeSandbox.uiSetBgMode('black'), true);
assert.strictEqual(themeRoot.attrs['data-bg-mode'], 'black');
assert.strictEqual(themeRoot.attrs['data-theme'], 'dark');
assert.strictEqual(themeRoot.style.colorScheme, 'dark');
assert.strictEqual(themeMeta.content, '#000000');
assert.deepStrictEqual(nativeThemeCalls, [false, true]);

// 跟随系统：系统当前为深色 -> 深色；系统浅色 -> 浅色
themeStore.lizi_ui_bg_mode_v1 = 'follow';
nativeSystemDarkResult = true;
assert.strictEqual(themeSandbox.applyUiTheme(), 'dark');
assert.strictEqual(themeRoot.attrs['data-bg-mode'], 'follow');
assert.strictEqual(themeRoot.attrs['data-theme'], 'dark');
nativeSystemDarkResult = false;
const savedNativeBridge = themeSandbox.window.LizhiNative;
themeSandbox.window.LizhiNative = null;
themeSandbox.window.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
assert.strictEqual(themeSandbox.applyUiTheme(), 'dark', '无原生桥时按 matchMedia 系统深色');
themeSandbox.window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
assert.strictEqual(themeSandbox.applyUiTheme(), 'light');
themeSandbox.window.LizhiNative = savedNativeBridge;

// 非法模式不保存、不应用、不提示
const beforeInvalidStore = JSON.stringify(themeStore);
const beforeInvalidToasts = themeToasts.length;
const beforeInvalidCalls = nativeThemeCalls.length;
assert.strictEqual(themeSandbox.uiSetBgMode('gray'), false);
assert.strictEqual(JSON.stringify(themeStore), beforeInvalidStore);
assert.strictEqual(themeToasts.length, beforeInvalidToasts);
assert.strictEqual(nativeThemeCalls.length, beforeInvalidCalls);

// 本地存储失败：不切换主题、不提示成功
themeStore.lizi_ui_bg_mode_v1 = 'white';
themeSandbox.applyUiTheme();
nativeThemeCalls.length = 0;
themeToasts.length = 0;
themeStorageFail = true;
assert.strictEqual(themeSandbox.uiSetBgMode('black'), false);
assert.strictEqual(themeStore.lizi_ui_bg_mode_v1, 'white', '存储失败时保留原背景模式');
assert.strictEqual(themeRoot.attrs['data-theme'], 'light');
assert.strictEqual(nativeThemeCalls.length, 0);
assert(themeToasts.some(t => t.indexOf('保存失败') >= 0));
themeStorageFail = false;

// 首屏早期引导脚本：在样式加载前直接设置 html 属性，无闪白且跟随系统深色
const bootScript = scripts.find(s => s.includes("localStorage.getItem('lizi_ui_bg_mode_v1')"));
assert(bootScript, 'Head theme boot script not found');
function runBootTheme(storeVal, systemDark) {
  const rootAttrs = {};
  const rootStyle = {};
  const meta = { content: '', setAttribute(k, v) { if (k === 'content') this.content = String(v); } };
  const sb = {
    localStorage: { getItem: () => storeVal },
    document: {
      documentElement: { setAttribute(k, v) { rootAttrs[k] = String(v); }, style: rootStyle },
      querySelector: () => meta
    },
    window: { matchMedia: () => ({ matches: systemDark }) }
  };
  vm.createContext(sb);
  vm.runInContext(bootScript, sb);
  return { rootAttrs, rootStyle, meta };
}
let boot = runBootTheme('black', false);
assert.deepStrictEqual(boot.rootAttrs, { 'data-bg-mode': 'black', 'data-theme': 'dark' });
assert.strictEqual(boot.meta.content, '#000000');
boot = runBootTheme('white', true);
assert.deepStrictEqual(boot.rootAttrs, { 'data-bg-mode': 'white', 'data-theme': 'light' });
assert.strictEqual(boot.meta.content, '#FFFFFF');
boot = runBootTheme('follow', true);
assert.deepStrictEqual(boot.rootAttrs, { 'data-bg-mode': 'follow', 'data-theme': 'dark' });
assert.strictEqual(boot.rootStyle.colorScheme, 'dark');
boot = runBootTheme('follow', false);
assert.deepStrictEqual(boot.rootAttrs, { 'data-bg-mode': 'follow', 'data-theme': 'light' });

// 设置页入口：三个选项与事件委托均已接入
assert(html.includes('id="bgSettingCard"'), '背景设置卡片缺失');
assert(html.includes("case 'set-bg-mode': uiSetBgMode(el.dataset.mode || 'follow');"));
assert.strictEqual((html.match(/data-action="set-bg-mode"/g) || []).length, 1, '背景选项通过同一模板渲染');
['follow', 'white', 'black'].forEach(mode => {
  assert(html.includes("['" + mode + "'"), '缺少背景模式选项 ' + mode);
});
assert(html.includes('data-mode="\' + mode + \'"'), '背景按钮缺少 data-mode');


// 跟随系统实时切换：matchMedia 监听与 Android 配置变化回调
let systemMatches = false;
let systemListener = null;
themeStore.lizi_ui_bg_mode_v1 = 'follow';
themeSandbox.window.LizhiNative = null;
themeSandbox.window.matchMedia = () => ({
  matches: systemMatches,
  addEventListener(type, fn) { if (type === 'change') systemListener = fn; },
  addListener(fn) { if (!systemListener) systemListener = fn; }
});
vm.runInContext(extractFunction(appScript, 'uiBindSystemTheme') + '\nuiBindSystemTheme();', themeSandbox);
assert.strictEqual(typeof systemListener, 'function', '应监听系统深浅色变化');
systemMatches = true;
systemListener();
assert.strictEqual(themeRoot.attrs['data-theme'], 'dark', '跟随系统应实时切到深色');
systemMatches = false;
systemListener();
assert.strictEqual(themeRoot.attrs['data-theme'], 'light', '跟随系统应实时切回浅色');
const nativeThemeCallbackLine = appScript.split('\n').find(l => l.includes('window.__liziSystemThemeChanged = function'));
assert(nativeThemeCallbackLine, '缺少 Android 系统主题变化回调');
vm.runInContext(nativeThemeCallbackLine, themeSandbox);
systemMatches = true;
themeSandbox.window.__liziSystemThemeChanged();
assert.strictEqual(themeRoot.attrs['data-theme'], 'dark', 'Android onConfigurationChanged 回调应刷新主题');
themeStore.lizi_ui_bg_mode_v1 = 'white';
systemMatches = false;
themeSandbox.applyUiTheme();
systemMatches = true;
themeSandbox.window.__liziSystemThemeChanged();
assert.strictEqual(themeRoot.attrs['data-theme'], 'light', '纯白模式不应被系统深色切换覆盖');
themeSandbox.window.LizhiNative = savedNativeBridge;
themeSandbox.window.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });

// 深色覆盖回归：审核发现的浅色残留关键选择器必须保留深色规则
const darkThemeCss = html.slice(html.indexOf('html[data-theme="dark"]'));
['.pop-insight', '.pick-btn.primary', '.ocr-illus', '.ocr-tips', '.donut-bg', '.home-edit-sheet',
 '.detail-close', '.cat-emoji-btn', '.saved-card button', '.dup-badge', '.xfer-hint', '.hm-head-right button.unrecord',
 '.pr-ico.today', '.bh-deco', '.ticket-item', '.lc-axis', '.btn.ghost', '.batch-card.saved'
].forEach(sel => {
  assert(darkThemeCss.includes(sel), '缺少深色覆盖: ' + sel);
});

console.log('HTML data-loss regression checks passed');


// 10. 首轮全量审核加固回归：导入上限、自定义分类/云端 OCR 清洗、WebDAV UTF-8 认证编码
const hardenSandbox = { __TE: TextEncoder, __btoa: function(s){ return Buffer.from(s, 'binary').toString('base64'); } };
vm.createContext(hardenSandbox);
vm.runInContext([
  "const IMPORT_LIMITS = Object.freeze({ MAX_CSV_CHARS: 10 * 1024 * 1024, MAX_CSV_ROWS: 50000, MAX_IMPORT_CUSTOM_CATS: 200 });",
  "const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;",
  "const CUSTOM_CAT_COLORS = [\"#7C6BFF\", \"#4C9AFF\"];",
  "const CATS = { expense: [{ id: \"food\", name: \"餐饮\" }, { id: \"other\", name: \"其他\" }], income: [{ id: \"salary\", name: \"工资\" }] };",
  "const TextEncoder = __TE; const btoa = __btoa;",
  extractFunction(appScript, "cleanImportText"),
  extractFunction(appScript, "normImportId"),
  extractFunction(appScript, "catAvatarSvg"),
  extractFunction(appScript, "sanitizeCustomCatEntry"),
  extractFunction(appScript, "sanitizeCustomCatList"),
  extractFunction(appScript, "sanitizeCloudOcrConfig"),
  extractConst(appScript, "AI_VISION_DEFAULTS"),
  extractFunction(appScript, "sanitizeAiVisionConfig"),
  extractFunction(appScript, "parseCSVText"),
  extractFunction(appScript, "utf8ToBase64")
].join("\n"), hardenSandbox);
assert.throws(function(){ hardenSandbox.parseCSVText("a\n".repeat(50001)); }, /行数过多/);
assert.strictEqual(hardenSandbox.sanitizeCustomCatEntry({ id: "food", name: "伪装", icon: "🍔" }, "expense", 0), null, "自定义分类不能覆盖内置分类 id");
const evilCat = hardenSandbox.sanitizeCustomCatEntry({ id: "c_1", name: "宠物", icon: "🐱", color: "#123456", iconSvg: "data:image/svg+xml,<svg onload=alert(1)>" }, "expense", 0);
assert.ok(evilCat && evilCat.iconSvg && evilCat.iconSvg.indexOf("data:image/svg+xml") === 0);
assert.strictEqual(decodeURIComponent(evilCat.iconSvg).includes("onload"), false, "导入的自定义 SVG 必须重新生成受控头像");
const dedupCats = hardenSandbox.sanitizeCustomCatList([{ id: "c_1", name: "宠物", icon: "🐱" }, { id: "c_1", name: "重复ID", icon: "🐶" }, { id: "c_2", name: "宠物", icon: "🐰" }], "expense");
assert.strictEqual(dedupCats.length, 1);
const cleanCfg = hardenSandbox.sanitizeCloudOcrConfig({ enabled: "true", provider: "evil", baiduApiKey: "k".repeat(1000), extra: "x" });
assert.strictEqual(cleanCfg.enabled, false);
assert.strictEqual(cleanCfg.provider, "baidu");
assert.strictEqual(cleanCfg.baiduApiKey.length, 512);
assert.strictEqual("extra" in cleanCfg, false);
assert.strictEqual(hardenSandbox.utf8ToBase64("张三:密码"), Buffer.from("张三:密码", "utf8").toString("base64"));

// 11. 代码审查 Top 5 回归：账本回收站顶层化、状态损坏隔离、保存失败回滚、导入上限、信任边界
vm.runInContext([
  extractConst(appScript, 'STORE_KEY'),
  extractConst(appScript, 'CORRUPT_STORE_PREFIX'),
  'var corruptStateNotice = null;',
  extractFunction(appScript, 'save').replace('function save(', 'function realSave(')
].join('\n'), backupSandbox);
backupSandbox.scheduleBudgetCheck = function(){};

function setupTwoLedgers() {
  resetBackupState();
  vm.runInContext([
    "state.ledgers = [",
    "  newLedgerObject('l_a', '账本A', '🏠', 'daily', [{ id: 'r1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01' }], 0, {}),",
    "  newLedgerObject('l_b', '账本B', '📒', 'daily', [], 0, {})",
    "];",
    "state.activeLedgerId = 'l_a';",
    "state.deletedLedgers = [];",
    "syncStateFromActiveLedger();"
  ].join('\n'), backupSandbox);
  backupSandbox.toasts = [];
  backupSandbox.failSave = false;
}

// 11.1 删除当前账本：回收站条目保存在顶层，切换后仍可恢复
setupTwoLedgers();
assert.strictEqual(backupSandbox.deleteLedger('l_a'), true);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_b');
assert.strictEqual(backupSandbox.state.deletedLedgers.length, 1, '删除当前账本后回收站不能丢失');
assert.strictEqual(backupSandbox.state.deletedLedgers[0].id, 'l_a');
assert.strictEqual(backupSandbox.state.deletedLedgers[0].ledger.records.length, 1);
assert.strictEqual(JSON.parse(backupSandbox.savedJson).deletedLedgers.length, 1, '持久化状态应包含顶层回收站');
assert(backupSandbox.toasts.some(function(t){ return t.includes('已移入回收站'); }));
assert.strictEqual(backupSandbox.ledgerRestore('l_a'), true);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_a');
assert.strictEqual(backupSandbox.state.deletedLedgers.length, 0);
assert.strictEqual(backupSandbox.state.records.length, 1);

// 11.2 删除账本保存失败：账本与回收站原样回滚，不提示成功
setupTwoLedgers();
backupSandbox.failSave = true;
assert.strictEqual(backupSandbox.deleteLedger('l_a'), false);
assert.strictEqual(backupSandbox.state.ledgers.length, 2);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_a');
assert.strictEqual(backupSandbox.state.deletedLedgers.length, 0);
assert.strictEqual(backupSandbox.toasts.some(function(t){ return t.includes('已移入回收站'); }), false);

// 11.3 切换账本保存失败：停留在原账本
setupTwoLedgers();
backupSandbox.failSave = true;
assert.strictEqual(backupSandbox.switchLedger('l_b'), false);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_a');
backupSandbox.failSave = false;
assert.strictEqual(backupSandbox.switchLedger('l_b'), true);
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_b');

// 11.3b 新建账本保存失败：不留下新账本；成功时创建并切换
backupSandbox.LEDGER_TEMPLATES = [{ id: 'daily', name: '日常账本', icon: '🏠', cats: { expense: [], income: [] } }];
setupTwoLedgers();
backupSandbox.failSave = true;
assert.strictEqual(backupSandbox.createLedger('新账本', 'daily'), false);
assert.strictEqual(backupSandbox.state.ledgers.length, 2, '创建失败不应留下新账本');
assert.strictEqual(backupSandbox.state.activeLedgerId, 'l_a');
backupSandbox.failSave = false;
assert.strictEqual(backupSandbox.createLedger('新账本', 'daily'), true);
assert.strictEqual(backupSandbox.state.ledgers.length, 3);
assert.strictEqual(backupSandbox.state.ledgers.find(function(l){ return l.id === backupSandbox.state.activeLedgerId; }).name, '新账本');

// 11.4 旧数据兼容：meta.deletedLedgers 读取时合并到顶层并清空 meta 副本
const legacyStore = new Map();
legacyStore.set('lizi_ledger_v1', JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [
    { id: 'l_a', name: 'A', icon: '🏠', template: 'daily', budget: 0, records: [],
      meta: { deletedLedgers: [{ id: 'l_old', deletedAt: 1700000000000, ledger: { id: 'l_old', name: '旧账本', records: [], meta: {} } }] } },
    { id: 'l_b', name: 'B', icon: '📒', template: 'daily', records: [], meta: {} }
  ]
}));
backupSandbox.localStorage = {
  getItem: function(k){ return legacyStore.has(k) ? legacyStore.get(k) : null; },
  setItem: function(k, v){ legacyStore.set(k, String(v)); }
};
vm.runInContext('corruptStateNotice = null;', backupSandbox);
const legacyState = backupSandbox.loadState();
assert.strictEqual(legacyState.deletedLedgers.length, 1);
assert.strictEqual(legacyState.deletedLedgers[0].id, 'l_old');
assert.strictEqual(legacyState.ledgers[0].meta.deletedLedgers.length, 0);

// 11.5 状态损坏：原始数据隔离备份后才允许保存覆盖
const corruptStore = new Map();
corruptStore.set('lizi_ledger_v1', '{broken json');
backupSandbox.localStorage = {
  getItem: function(k){ return corruptStore.has(k) ? corruptStore.get(k) : null; },
  setItem: function(k, v){ corruptStore.set(k, String(v)); }
};
backupSandbox.state = backupSandbox.loadState();
assert.strictEqual(backupSandbox.corruptStateNotice.quarantined, true);
const quarantineKey = backupSandbox.corruptStateNotice.key;
assert(quarantineKey.indexOf('lizi_ledger_corrupt_') === 0);
assert.strictEqual(corruptStore.get(quarantineKey), '{broken json');
assert.strictEqual(corruptStore.get('lizi_ledger_v1'), '{broken json', '隔离后、保存前原 key 不应被改动');
backupSandbox.state.deletedLedgers = [{ id: 'l_bin', deletedAt: 1700000000000, ledger: { id: 'l_bin', name: '回收站账本', records: [], meta: {} } }];
assert.strictEqual(backupSandbox.realSave(), true);
assert.strictEqual(JSON.parse(corruptStore.get('lizi_ledger_v1')).deletedLedgers.length, 1, '真实 save() 应把回收站写到顶层');
assert.strictEqual(corruptStore.get(quarantineKey), '{broken json', '保存新状态后隔离备份仍保留');
assert.strictEqual(JSON.parse(corruptStore.get('lizi_ledger_v1')).ledgers.length, 1);

// 11.6 隔离失败：禁止保存覆盖原始损坏数据
const stuckStore = new Map();
stuckStore.set('lizi_ledger_v1', '{broken json');
backupSandbox.localStorage = {
  getItem: function(k){ return stuckStore.has(k) ? stuckStore.get(k) : null; },
  setItem: function(k, v){
    if (k.indexOf('lizi_ledger_corrupt_') === 0) throw new Error('quota');
    stuckStore.set(k, String(v));
  }
};
backupSandbox.state = backupSandbox.loadState();
assert.strictEqual(backupSandbox.corruptStateNotice.quarantined, false);
backupSandbox.toasts = [];
assert.strictEqual(backupSandbox.realSave(), false);
assert.strictEqual(stuckStore.get('lizi_ledger_v1'), '{broken json', '隔离失败时不得覆盖原始数据');
assert(backupSandbox.toasts.some(function(t){ return t.includes('已暂停保存'); }));
vm.runInContext('corruptStateNotice = null;', backupSandbox);

// 11.7 导入资源上限：文件大小、CSV 行/列/单元格、XLSX 解压与声明大小
const importSandbox = { TextDecoder, Blob, Response, DecompressionStream };
vm.createContext(importSandbox);
vm.runInContext([
  extractBetween(appScript, 'const IMPORT_LIMITS = Object.freeze({', '});') + '});',
  extractFunction(appScript, 'parseCSVText'),
  extractFunction(appScript, 'inflateRaw').replace('function inflateRaw', 'async function inflateRaw'),
  extractFunction(appScript, 'unzipXlsx').replace('function unzipXlsx', 'async function unzipXlsx')
].join('\n'), importSandbox);
assert.deepStrictEqual(JSON.parse(JSON.stringify(importSandbox.parseCSVText('a,b\n1,2'))), [['a', 'b'], ['1', '2']]);
assert.throws(function(){ importSandbox.parseCSVText('a\n'.repeat(50001)); }, /行数过多/);
assert.throws(function(){ importSandbox.parseCSVText(new Array(65).fill('x').join(',')); }, /列数过多/);
assert.throws(function(){ importSandbox.parseCSVText('x'.repeat(100001)); }, /单元格内容过长/);

function craftZipWithDeclaredSize(uncompSize) {
  const name = Buffer.from('xl/worksheets/sheet1.xml', 'utf8');
  const local = Buffer.alloc(30 + name.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  name.copy(local, 30);
  const central = Buffer.alloc(46 + name.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(0, 20);
  central.writeUInt32LE(uncompSize, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42);
  name.copy(central, 46);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(local.length, 16);
  return Buffer.concat([local, central, eocd]);
}

(async function(){
  const zlib = require('zlib');
  const deflated = zlib.deflateRawSync(Buffer.alloc(200000, 65));
  await assert.rejects(
    importSandbox.inflateRaw(new Uint8Array(deflated), 10000),
    /解压后内容过大/,
    'inflateRaw 必须在解压过程中 enforcing 上限'
  );
  const inflated = await importSandbox.inflateRaw(new Uint8Array(deflated), 300000);
  assert.strictEqual(inflated.length, 200000);
  await assert.rejects(
    importSandbox.unzipXlsx(new Uint8Array(craftZipWithDeclaredSize(100 * 1024 * 1024))),
    /过大/,
    'XLSX 声明解压大小超限应在读取条目前拒绝'
  );
  console.log('HTML import limit checks passed');
})().catch(function(e){ console.error(e); process.exit(1); });

// 11.8 信任边界：安全 CSP 指令、测试钩子默认关闭、PDF 上限已接入
assert(html.includes('http-equiv="Content-Security-Policy"'), '缺少 CSP meta');
assert(html.includes("object-src 'none'"), 'CSP 应禁用 object');
assert(html.includes("base-uri 'none'"), 'CSP 应禁用 base 改写');
assert(html.includes('lizi_debug_hooks'), '测试钩子应由显式开关门控');
assert(html.includes('if (liziTestHooksEnabled())'), 'window.__lizi 不应无条件暴露');
assert(html.includes('pdf.numPages > IMPORT_LIMITS.MAX_PDF_PAGES'), 'PDF 页数上限未接入');
assert(html.includes('textItemTotal > IMPORT_LIMITS.MAX_PDF_TEXT_ITEMS'), 'PDF 文本项上限未接入');
assert(html.includes('Number(file.size) > IMPORT_LIMITS.MAX_IMPORT_FILE_BYTES'), 'Excel/CSV/PDF 入口文件大小上限未接入');
console.log('HTML review top5 checks passed');

// 12. 审查 Top5 第2/3项 + 隔离副本：冲突裁决、墓碑、预览 dryRun、AA/API 已在上文覆盖
// 12.1 sanitizeImportedRecord 的 updatedAt：有效值保留，缺失用 createdAt 原始值，都缺失为 0（不用 Date.now 冒充）
const san1 = backupSandbox.sanitizeImportedRecord({ id: 'x1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', createdAt: 1700000000000 });
assert.strictEqual(san1.updatedAt, 1700000000000);
const san2 = backupSandbox.sanitizeImportedRecord({ id: 'x2', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', createdAt: 1700000000000, updatedAt: 1800000000000 });
assert.strictEqual(san2.updatedAt, 1800000000000);
assert.strictEqual(san2.createdAt, 1700000000000);
const san3 = backupSandbox.sanitizeImportedRecord({ id: 'x3', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01' });
assert.strictEqual(san3.updatedAt, 0, 'createdAt/updatedAt 都缺失时 updatedAt 应为 0');
assert.strictEqual(backupSandbox.recordUpdatedAt(san3), 0, '未知更新时间不应被默认 createdAt 冒充');
const san4 = backupSandbox.sanitizeImportedRecord({ id: 'x4', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', createdAt: 1700000000000, updatedAt: 'bad' });
assert.strictEqual(san4.updatedAt, 1700000000000);
assert.strictEqual(backupSandbox.recordUpdatedAt({ createdAt: 1700000000000 }), 1700000000000, '旧记录无 updatedAt 时用 createdAt');
assert.strictEqual(backupSandbox.recordUpdatedAt({}), 0);

// 12.2 mergeRecordsArray 裁决矩阵：新替换 / 旧跳过 / 相等不同冲突保留本地 / 相等相同幂等
const adjArr = [{ id: 'r1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', time: '12:00', note: '本地', createdAt: 1700000000000, updatedAt: 1700000000000 }];
let adj = backupSandbox.mergeRecordsArray(adjArr, [{ id: 'r1', type: 'expense', amount: 200, cat: 'other', date: '2026-12-01', note: '新版', createdAt: 1700000000000, updatedAt: 1800000000000 }]);
assert.strictEqual(adj.updated, 1);
assert.strictEqual(adjArr[0].amount, 200);
assert.strictEqual(adjArr[0].updatedAt, 1800000000000, '合并替换应保留来路 updatedAt，不打 now');
adj = backupSandbox.mergeRecordsArray(adjArr, [{ id: 'r1', type: 'expense', amount: 300, cat: 'other', date: '2026-12-01', note: '旧版', createdAt: 1700000000000, updatedAt: 1600000000000 }]);
assert.strictEqual(adj.skippedStale, 1);
assert.strictEqual(adjArr[0].amount, 200, '来路旧版本不应覆盖本地');
adj = backupSandbox.mergeRecordsArray(adjArr, [{ id: 'r1', type: 'expense', amount: 400, cat: 'other', date: '2026-12-01', note: '冲突', createdAt: 1700000000000, updatedAt: 1800000000000 }]);
assert.strictEqual(adj.conflicts, 1);
assert.strictEqual(adjArr[0].amount, 200, '时间相等但内容不同应保留本地');
adj = backupSandbox.mergeRecordsArray(adjArr, [{ id: 'r1', type: 'expense', amount: 200, cat: 'other', date: '2026-12-01', note: '新版', createdAt: 1700000000000, updatedAt: 1800000000000 }]);
assert.strictEqual(adj.unchanged, 1);
assert.strictEqual(adj.updated, 0);
const unknownArr = [{ id: 'u1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', time: '12:00', note: '' }];
adj = backupSandbox.mergeRecordsArray(unknownArr, [{ id: 'u1', type: 'expense', amount: 200, cat: 'other', date: '2026-12-01' }]);
assert.strictEqual(adj.conflicts, 1, '双方时间未知且内容不同应冲突保留本地');
assert.strictEqual(unknownArr[0].amount, 100);
adj = backupSandbox.mergeRecordsArray(unknownArr, [{ id: 'u1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01' }]);
assert.strictEqual(adj.unchanged, 1, '双方时间未知且内容相同应幂等跳过');

// 12.3 墓碑：压制新增、删除本地已有并合成回收站、记录更新则删墓碑
const tombMeta = { recordTombstones: [{ id: 'gone', deletedAt: 1800000000000, ledgerId: 'l_daily' }], deletedRecords: [] };
const tombArr = [];
let tombRes = backupSandbox.mergeRecordsArray(tombArr, [{ id: 'gone', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1700000000000 }], { meta: tombMeta, ledgerId: 'l_daily' });
assert.strictEqual(tombRes.skippedTombstone, 1);
assert.strictEqual(tombArr.length, 0, '墓碑应压制旧备份复活');
tombRes = backupSandbox.mergeRecordsArray(tombArr, [{ id: 'gone', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1900000000000 }], { meta: tombMeta, ledgerId: 'l_daily' });
assert.strictEqual(tombRes.added, 1, '删除后更新的记录应能恢复');
assert.strictEqual(tombMeta.recordTombstones.length, 0, '记录更新应删除墓碑');
const victimMeta = { recordTombstones: [{ id: 'victim', deletedAt: 1800000000000, ledgerId: 'l_daily' }], deletedRecords: [] };
const victimArr = [{ id: 'victim', type: 'expense', amount: 500, cat: 'other', date: '2026-12-01', time: '12:00', note: '待删', createdAt: 1700000000000, updatedAt: 1700000000000 }];
tombRes = backupSandbox.mergeRecordsArray(victimArr, [], { meta: victimMeta, ledgerId: 'l_daily' });
assert.strictEqual(tombRes.deleted, 1);
assert.strictEqual(victimArr.length, 0, '来路墓碑应移除本地已有记录');
assert.strictEqual(victimMeta.deletedRecords.length, 1, '墓碑删除应合成回收站条目');
assert.strictEqual(victimMeta.deletedRecords[0].record.id, 'victim');
tombRes = backupSandbox.mergeRecordsArray(victimArr, [{ id: 'victim', type: 'expense', amount: 500, cat: 'other', date: '2026-12-01', updatedAt: 1900000000000 }], { meta: victimMeta, ledgerId: 'l_daily' });
assert.strictEqual(tombRes.added, 1);
assert.strictEqual(victimMeta.recordTombstones.length, 0);
assert.strictEqual(victimMeta.deletedRecords.length, 0, '记录恢复后回收站条目应移除');
// 墓碑清洗：同 ID 取最大 deletedAt，上限 2000
const cleanedTombs = backupSandbox.sanitizeRecordTombstonesValue([
  { id: 'a', deletedAt: 1700000000000 }, { id: 'a', deletedAt: 1800000000000 },
  { id: 'bad id', deletedAt: 1800000000000 }, { id: 'b', deletedAt: 0 }
]);
assert.deepStrictEqual(plain(cleanedTombs), [{ id: 'a', deletedAt: 1800000000000, ledgerId: '' }]);

// 12.4 mergeBackupObject dryRun：返回统计但不 save/render/toast 且状态不变
resetBackupState();
backupSandbox.state.records.push({ id: 'keep_dry', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', time: '12:00', note: '本地', createdAt: 1700000000000, updatedAt: 1700000000000 });
vm.runInContext('syncActiveLedgerSnapshot();', backupSandbox);
const beforeDry = snapshotState();
backupSandbox.saveCalls = []; backupSandbox.renderCalls = 0; backupSandbox.toasts = []; backupSandbox.closeCalls = 0;
const dryStats = backupSandbox.mergeBackupObject({
  ledgers: [{ id: 'l_daily', name: '日常账本', records: [
    { id: 'new_dry', type: 'expense', amount: 200, cat: 'other', date: '2026-12-02', updatedAt: 1800000000000 },
    { id: 'keep_dry', type: 'expense', amount: 999, cat: 'other', date: '2026-12-01', updatedAt: 1600000000000 }
  ], meta: {} }],
  activeLedgerId: 'l_daily'
}, { dryRun: true });
assert.strictEqual(dryStats.added, 1);
assert.strictEqual(dryStats.skippedStale, 1);
assert.deepStrictEqual(snapshotState(), beforeDry, 'dryRun 不应改变状态');
assert.strictEqual(backupSandbox.saveCalls.length, 0, 'dryRun 不应 save');
assert.strictEqual(backupSandbox.renderCalls, 0, 'dryRun 不应 render');
assert.strictEqual(backupSandbox.toasts.length, 0, 'dryRun 不应 toast');
assert.strictEqual(backupSandbox.closeCalls, 0, 'dryRun 不应关工具页');

// 12.5 墓碑防复活全链路：deletedRecords 派生墓碑 → 旧备份压制 → 更新版本恢复
resetBackupState();
backupSandbox.mergeBackupObject({
  ledgers: [{ id: 'l_daily', name: '日常账本', records: [
    { id: 'rec_keep', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1700000000000 }
  ], meta: { deletedRecords: [{ id: 'rec_gone', deletedAt: 1800000000000, ledgerId: 'l_daily', record: { id: 'rec_gone', type: 'expense', amount: 500, cat: 'other', date: '2026-12-01', updatedAt: 1700000000000 } }] } }],
  activeLedgerId: 'l_daily'
});
assert.strictEqual(backupSandbox.state.records.length, 1);
assert(backupSandbox.state.meta.recordTombstones.some(function(t){ return t.id === 'rec_gone'; }), 'deletedRecords 应派生墓碑');
const resurrectRes = backupSandbox.mergeBackupObject({
  ledgers: [{ id: 'l_daily', name: '日常账本', records: [
    { id: 'rec_gone', type: 'expense', amount: 500, cat: 'other', date: '2026-12-01', updatedAt: 1700000000000 }
  ], meta: {} }],
  activeLedgerId: 'l_daily'
});
assert.strictEqual(resurrectRes.skippedTombstone, 1);
assert.strictEqual(backupSandbox.state.records.some(function(r){ return r.id === 'rec_gone'; }), false, '旧备份不应复活已删记录');
const restoredRes = backupSandbox.mergeBackupObject({
  ledgers: [{ id: 'l_daily', name: '日常账本', records: [
    { id: 'rec_gone', type: 'expense', amount: 600, cat: 'other', date: '2026-12-01', updatedAt: 1900000000000 }
  ], meta: {} }],
  activeLedgerId: 'l_daily'
});
assert.strictEqual(restoredRes.added, 1);
assert(backupSandbox.state.records.some(function(r){ return r.id === 'rec_gone' && r.amount === 600; }));
assert.strictEqual(backupSandbox.state.meta.recordTombstones.some(function(t){ return t.id === 'rec_gone'; }), false);

// 12.6 账本级墓碑低成本子集：旧备份不重建已删账本，新备份可以
resetBackupState();
backupSandbox.state.deletedLedgers = [{ id: 'l_gone', deletedAt: 1800000000000, ledger: { id: 'l_gone', name: '已删账本', records: [], meta: {} } }];
const ledgerSkipRes = backupSandbox.mergeBackupObject({
  exportedAt: new Date(1700000000000).toISOString(),
  ledgers: [{ id: 'l_gone', name: '旧账本', records: [{ id: 'x1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01' }], meta: {} }],
  activeLedgerId: 'l_gone'
});
assert.strictEqual(ledgerSkipRes.skippedLedgers, 1);
assert.strictEqual(backupSandbox.state.ledgers.some(function(l){ return l.id === 'l_gone'; }), false, '导出早于删除的备份不应重建账本');
backupSandbox.mergeBackupObject({
  exportedAt: new Date(1900000000000).toISOString(),
  ledgers: [{ id: 'l_gone', name: '新账本', records: [{ id: 'x1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01' }], meta: {} }],
  activeLedgerId: 'l_gone'
});
assert(backupSandbox.state.ledgers.some(function(l){ return l.id === 'l_gone'; }), '导出晚于删除的备份应可重建账本');

// 12.7 旧版单账本导入：顶层 recordTombstones 生效且先 meta 后 records
resetBackupState();
const legacyTombRes = backupSandbox.mergeBackupObject({
  records: [{ id: 'leg_gone', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1700000000000 }],
  recordTombstones: [{ id: 'leg_gone', deletedAt: 1800000000000, ledgerId: 'l_daily' }]
});
assert.strictEqual(legacyTombRes.skippedTombstone, 1);
assert.strictEqual(backupSandbox.state.records.length, 0);
assert(backupSandbox.state.meta.recordTombstones.some(function(t){ return t.id === 'leg_gone'; }));

// 12.8 预览确认文案：明文警告 + 合并不是清空 + 计数；取消不合并
vm.runInContext([extractFunction(appScript, 'previewAndConfirmMerge')].join('\n'), backupSandbox);
resetBackupState();
let previewMsg = '';
backupSandbox.confirm = function(msg){ previewMsg = String(msg); return false; };
const beforePreview = snapshotState();
assert.strictEqual(backupSandbox.previewAndConfirmMerge({
  records: [{ id: 'p1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1800000000000 }]
}, { plain: true }), null);
assert(previewMsg.includes('未加密的明文备份'), '明文预览应有未加密警告');
assert(previewMsg.includes('这是合并，不是清空'), '预览应说清是合并不是清空');
assert(previewMsg.includes('新增 1 条') && previewMsg.includes('更新 0 条') && previewMsg.includes('跳过 0 条') && previewMsg.includes('删除 0 条'));
assert.deepStrictEqual(snapshotState(), beforePreview, '预览取消不应改变状态');
backupSandbox.confirm = function(){ return true; };
assert.strictEqual(backupSandbox.previewAndConfirmMerge({
  records: [{ id: 'p1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01', updatedAt: 1800000000000 }]
}, { plain: false }).added, 1);

// 12.9 隔离副本：prune 保留最近 3 份、quarantine 后自动 prune
function mockLocalStorage(store) {
  return {
    get length(){ return store.size; },
    key: function(i){ return Array.from(store.keys())[i] || null; },
    getItem: function(k){ return store.has(k) ? store.get(k) : null; },
    setItem: function(k, v){ store.set(k, String(v)); },
    removeItem: function(k){ store.delete(k); }
  };
}
const pruneStore = new Map();
[1000, 2000, 3000, 4000, 5000].forEach(function(ts){ pruneStore.set('lizi_ledger_corrupt_' + ts, 'raw' + ts); });
pruneStore.set('other_key', 'keep');
backupSandbox.localStorage = mockLocalStorage(pruneStore);
assert.deepStrictEqual(plain(backupSandbox.pruneCorruptQuarantine(3)),
  ['lizi_ledger_corrupt_5000', 'lizi_ledger_corrupt_4000', 'lizi_ledger_corrupt_3000']);
assert.strictEqual(pruneStore.has('lizi_ledger_corrupt_1000'), false);
assert.strictEqual(pruneStore.get('other_key'), 'keep');
const newQuarantineKey = backupSandbox.quarantineCorruptState('fresh-raw');
assert(newQuarantineKey.indexOf('lizi_ledger_corrupt_') === 0);
assert.strictEqual(backupSandbox.listCorruptQuarantineKeys().length, 3, 'quarantine 成功后应 prune 到 3 份');
assert.strictEqual(pruneStore.get(newQuarantineKey), 'fresh-raw');

// 12.10 getItem 抛错：readFailed 阻断 save
backupSandbox.localStorage = {
  getItem: function(){ throw new Error('read fail'); },
  setItem: function(){}
};
vm.runInContext('corruptStateNotice = null;', backupSandbox);
backupSandbox.state = backupSandbox.loadState();
assert.strictEqual(backupSandbox.corruptStateNotice.readFailed, true);
assert.strictEqual(backupSandbox.corruptStateNotice.quarantined, false);
backupSandbox.toasts = [];
assert.strictEqual(backupSandbox.realSave(), false, 'readFailed 时应阻断 save');
assert(backupSandbox.toasts.some(function(t){ return t.includes('读取失败') && t.includes('已暂停保存'); }));

// 12.11 部分损坏：dropped>0 时隔离原始数据 + 提示信息，完好记录保留
const partialRaw = JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [{ id: 'l_a', name: 'A', icon: '🏠', template: 'daily', budget: 0, meta: {}, records: [
    { id: 'ok1', type: 'expense', amount: 100, cat: 'other', date: '2026-12-01' },
    { id: 'bad1' },
    null
  ] }]
});
const partialStore = new Map([['lizi_ledger_v1', partialRaw]]);
backupSandbox.localStorage = mockLocalStorage(partialStore);
vm.runInContext('corruptStateNotice = null;', backupSandbox);
const partialState = backupSandbox.loadState();
assert.strictEqual(partialState.records.length, 1);
assert.strictEqual(backupSandbox.corruptStateNotice.partial, true);
assert.strictEqual(backupSandbox.corruptStateNotice.dropped, 2);
assert.strictEqual(backupSandbox.corruptStateNotice.quarantined, true);
assert.strictEqual(partialStore.get(backupSandbox.corruptStateNotice.key), partialRaw, '部分损坏应隔离原始数据');
vm.runInContext('corruptStateNotice = null;', backupSandbox);

// 12.12 其余打戳路径：OCR / 周期 / 互转合并 / 去重 / AA 清除 / 回收站恢复
const stampSandbox = {};
vm.createContext(stampSandbox);
vm.runInContext([
  extractConst(appScript, 'own'),
  extractConst(appScript, 'uid'),
  extractConst(appScript, 'isPayId'),
  extractConst(appScript, 'SAFE_ID_RE'),
  extractFunction(appScript, 'validRecordTs'),
  extractFunction(appScript, 'recordUpdatedAt'),
  extractFunction(appScript, 'touchRecord'),
  extractFunction(appScript, 'normImportId'),
  extractFunction(appScript, 'sanitizeRecordTombstoneItem'),
  extractFunction(appScript, 'sanitizeRecordTombstonesValue'),
  extractFunction(appScript, 'addRecordTombstone'),
  extractFunction(appScript, 'removeRecordTombstone'),
  'const PAY_MAP = { wechat:{}, alipay:{}, bankcard:{}, cash:{}, other:{} };',
  extractFunction(appScript, 'deepClone'),
  extractFunction(appScript, 'buildOcrRecordFromDraft'),
  extractFunction(appScript, 'recurringRecord'),
  extractFunction(appScript, 'mergeRecordAsTransfer'),
  extractFunction(appScript, 'dupRemove'),
  extractFunction(appScript, 'aaClearSplit'),
  extractFunction(appScript, 'recycleLedgerId'),
  extractFunction(appScript, 'recycleRecordById'),
  extractFunction(appScript, 'restoreDeletedRecord'),
  extractFunction(appScript, 'restoreStateSnapshot')
].join('\n'), stampSandbox);
stampSandbox.catExists = function(){ return true; };
stampSandbox.ymd = function(){ return '2026-12-28'; };
stampSandbox.hm = function(){ return '12:00'; };
stampSandbox.recFingerprint = function(){ return 'fp'; };
stampSandbox.sameCard = function(a, b){ return String(a || '').trim() === String(b || '').trim(); };
stampSandbox.save = function(){ return !stampSandbox.failSave; };
stampSandbox.render = function(){};
stampSandbox.renderToolPage = function(){};
stampSandbox.toast = function(){};
stampSandbox.failSave = false;
const ocrRec = stampSandbox.buildOcrRecordFromDraft({ type: 'expense', amount: '12.5', date: '2026-12-01', time: '12:00', note: 'x', pay: 'wechat', payAcct: '', cat: 'food' });
assert(ocrRec.updatedAt > 0 && ocrRec.updatedAt === ocrRec.createdAt, 'OCR 入账应打 updatedAt');
const recRec = stampSandbox.recurringRecord({ id: 'rc1', type: 'expense', amount: 100, cat: 'other', note: '', pay: 'wechat', payAcct: '' }, '2026-12-01');
assert(recRec.updatedAt > 0 && recRec.updatedAt === recRec.createdAt, '周期记账应打 updatedAt');
const xferM = { id: 'm1', type: 'income', amount: 100, date: '2026-12-01', time: '12:00', note: '', payAcct: '卡B', updatedAt: 1700000000000 };
assert.strictEqual(stampSandbox.mergeRecordAsTransfer(xferM, { type: 'expense', payAcct: '卡A', time: '12:00', extId: 'b:1', source: 'bank' }), true);
assert(xferM.updatedAt > 1700000000000, '互转合并应打 updatedAt');
// dupRemove：保留记录有变更才打戳，被删写墓碑
stampSandbox.state = { activeLedgerId: 'l_daily', records: [
  { id: 'keep1', type: 'expense', amount: 100, date: '2026-12-01', note: '', extId: 'h:1', updatedAt: 1700000000000 },
  { id: 'dup1', type: 'expense', amount: 100, date: '2026-12-01', note: '补备注', extId: 'x:order1', updatedAt: 1700000000000 }
], meta: {}, ledgers: [] };
assert.strictEqual(stampSandbox.dupRemove(['dup1'], 'keep1'), 1);
assert(stampSandbox.state.records[0].updatedAt > 1700000000000, 'dupRemove 保留记录有变更应打戳');
assert.strictEqual(stampSandbox.state.meta.recordTombstones.length, 1);
assert.strictEqual(stampSandbox.state.meta.recordTombstones[0].id, 'dup1');
stampSandbox.state.records.push({ id: 'dup2', type: 'expense', amount: 100, date: '2026-12-01', note: '已有', extId: 'h:2', updatedAt: 1700000000000 });
stampSandbox.state.records[0].updatedAt = 1700000000000;
assert.strictEqual(stampSandbox.dupRemove(['dup2'], 'keep1'), 1);
assert.strictEqual(stampSandbox.state.records[0].updatedAt, 1700000000000, 'dupRemove 保留记录无变更不应打戳');
// aaClearSplit 打戳 + 保存失败回滚
stampSandbox.state.records = [{ id: 'aa1', type: 'expense', amount: 100, date: '2026-12-01', updatedAt: 1700000000000, split: { payer: 'me', participants: ['me'], mode: 'equal' } }];
stampSandbox.failSave = true;
assert.strictEqual(stampSandbox.aaClearSplit('aa1'), false);
assert.strictEqual(stampSandbox.state.records[0].updatedAt, 1700000000000, 'aaClearSplit 保存失败应回滚 updatedAt');
assert(stampSandbox.state.records[0].split, 'aaClearSplit 保存失败应回滚 split');
stampSandbox.failSave = false;
assert.strictEqual(stampSandbox.aaClearSplit('aa1'), true);
assert(stampSandbox.state.records[0].updatedAt > 1700000000000, 'aaClearSplit 应打 updatedAt');
// recycle 写墓碑 → restore 移除墓碑并打戳
stampSandbox.state = { activeLedgerId: 'l_daily', records: [
  { id: 'cyc1', type: 'expense', amount: 100, date: '2026-12-01', time: '12:00', note: '循环', updatedAt: 1700000000000 }
], meta: { deletedRecords: [] }, ledgers: [] };
assert.strictEqual(stampSandbox.recycleRecordById('cyc1'), true);
assert.strictEqual(stampSandbox.state.meta.recordTombstones.length, 1, 'recycle 应写墓碑');
assert.strictEqual(stampSandbox.restoreDeletedRecord('cyc1'), true);
assert.strictEqual(stampSandbox.state.records.length, 1);
assert(stampSandbox.state.records[0].updatedAt > 1700000000000, 'restore 应打 updatedAt');
assert.strictEqual(stampSandbox.state.meta.recordTombstones.length, 0, 'restore 应移除墓碑');

// 12.13 入口接线静态检查：三入口预览、WebDAV 低风险检查/取消、隔离副本节
assert(html.includes('previewAndConfirmMerge(d, { plain: true })'), '本地明文/隔离恢复应走预览确认');
assert(html.includes('previewAndConfirmMerge(d, { plain: false })'), '本地加密应走预览确认');
assert(html.includes('previewAndConfirmMerge(d, { plain: wasPlain })'), 'WebDAV 应按明文/加密走预览确认');
assert(html.includes('已取消导入，加密备份仍保留'), '加密导入取消不应丢 pendingEncryptedBackup');
assert(html.includes('remoteExportedAt > lastSyncAt'), 'WebDAV 上传前应比较远端 exportedAt 与 lastSyncAt');
assert(html.includes('无法用当前备份密码解密/解析，继续上传将覆盖它'), 'WebDAV 远端无法解密时应确认覆盖');
assert(html.includes('已取消上传，未覆盖云端备份'));
assert(html.includes('已取消恢复，未合并云端备份'), 'WebDAV 恢复取消应设状态文案');
assert(html.includes('lastSyncAt: Date.now()'), 'WebDAV 恢复成功应更新 lastSyncAt');
assert(html.includes('state.meta.webdav.lastSyncAt = Date.now()'), 'WebDAV 上传成功应更新 lastSyncAt');
assert(html.includes('data-action="quarantine-export"') && html.includes('data-action="quarantine-restore"') && html.includes('data-action="quarantine-delete"'), '备份工具页应有隔离副本导出/恢复/删除入口');
assert(html.includes('包含全部账本与敏感信息'), '隔离副本导出应警告含敏感信息');
assert((html.match(/touchRecord\(rec, rec\.createdAt\)/g) || []).length >= 6, '新增类路径（手动/OCR/Excel/银行/API）应打戳');
console.log('HTML conflict/tombstone/quarantine checks passed');

// 13. 全量审核 Top5 第1/3/4(JS)项：API 配置全局化、去 CDN+CSP、loadState 完整清洗
function resetGlobalApiSandbox(store) {
  backupSandbox.localStorage = mockLocalStorage(store);
  backupSandbox.nativeSecrets = {};
  backupSandbox.window = { scrollTo: function(){}, LizhiNative: {
    saveNamedSecret: function(name, value){ backupSandbox.nativeSecrets[name] = value; return true; },
    hasNamedSecret: function(name){ return !!backupSandbox.nativeSecrets[name]; },
    clearNamedSecret: function(name){ delete backupSandbox.nativeSecrets[name]; return true; }
  } };
  vm.runInContext('globalApiCfgCache = null; globalApiCfgDirty = false; apiCfgMigratedLegacy = false; legacyApiTokenPending = ""; apiSessionToken = ""; corruptStateNotice = null; apiRuntime = { running: false, port: 0 };', backupSandbox);
}
// 13.1 配置迁移：多账本时取已启用者(当前账本未启用),Token 进 Keystore 不进全局 key,账本内旧配置删除
const tokA = 'token-a-disabled-0001-' + 'a'.repeat(20);
const tokB = 'token-b-enabled-0002-' + 'b'.repeat(20);
const tokA2 = 'token-a-enabled-0003-' + 'c'.repeat(20);
const tokB2 = 'token-b-enabled-0004-' + 'd'.repeat(20);
const tokG = 'token-global-0005-' + 'e'.repeat(20);
const migStore = new Map();
migStore.set('lizi_ledger_v1', JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [
    { id: 'l_a', name: 'A', icon: '🏠', template: 'daily', budget: 0, records: [], meta: { api: { enabled: false, port: 18765, token: tokA } } },
    { id: 'l_b', name: 'B', icon: '📒', template: 'daily', budget: 0, records: [], meta: { api: { enabled: true, port: 19001, token: tokB } } }
  ]
}));
resetGlobalApiSandbox(migStore);
backupSandbox.state = backupSandbox.loadState();
assert.deepStrictEqual(JSON.parse(migStore.get('lizi_local_api_v1')), { enabled: true, port: 19001 }, '迁移应取已启用账本配置且全局 key 只存 enabled/port');
assert(!migStore.get('lizi_local_api_v1').includes(tokB), '全局 key 不应含 Token 明文');
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokB, '旧 Token 应迁入 Keystore');
assert.strictEqual(backupSandbox.apiCfg().token, undefined);
backupSandbox.state.ledgers.forEach(function(l){ assert.strictEqual(l.meta.api, undefined, '迁移后账本内旧 api 配置应删除'); });
assert.strictEqual(JSON.stringify(backupSandbox.buildBackupObject()).includes(tokB), false, '备份导出不应含 API Token');
// 当前账本已启用时优先当前账本;全局 key 已存在时以全局为准,其旧明文 Token 同样迁 Keystore 并从 key 去掉
const migStore2 = new Map();
migStore2.set('lizi_ledger_v1', JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [
    { id: 'l_a', name: 'A', records: [], meta: { api: { enabled: true, port: 18766, token: tokA2 } } },
    { id: 'l_b', name: 'B', records: [], meta: { api: { enabled: true, port: 19002, token: tokB2 } } }
  ]
}));
resetGlobalApiSandbox(migStore2);
backupSandbox.loadState();
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokA2, '当前账本已启用时应优先当前账本 Token');
migStore2.set('lizi_local_api_v1', JSON.stringify({ enabled: false, port: 18770, token: tokG }));
resetGlobalApiSandbox(migStore2);
backupSandbox.loadState();
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokG, '全局 key 旧明文 Token 应迁入 Keystore');
assert.deepStrictEqual(JSON.parse(migStore2.get('lizi_local_api_v1')), { enabled: false, port: 18770 }, '全局配置已存在时不应被旧账本配置覆盖且应去掉明文 Token');
assert.strictEqual(backupSandbox.apiCfg().enabled, false);
// 独立 HTML 版无桥:旧 Token 暂留全局 key pending 待重试,不静默丢弃;下次有桥启动时迁入并去掉明文
const migStore3 = new Map();
migStore3.set('lizi_ledger_v1', JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [{ id: 'l_a', name: 'A', records: [], meta: { api: { enabled: true, port: 18765, token: tokB } } }]
}));
resetGlobalApiSandbox(migStore3);
backupSandbox.window = { scrollTo: function(){} };
backupSandbox.loadState();
assert.strictEqual(JSON.parse(migStore3.get('lizi_local_api_v1')).token, tokB, '无桥时旧 Token 应 pending 暂留待迁移');
resetGlobalApiSandbox(migStore3);
backupSandbox.loadState();
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokB, '有桥重启后 pending Token 应迁入 Keystore');
assert.deepStrictEqual(JSON.parse(migStore3.get('lizi_local_api_v1')), { enabled: true, port: 18765 }, 'pending 迁移后全局 key 应去掉明文 Token');

// 13.2 切/新建/删账本配置与原生 Token 不变、服务不停;清空停服务清配置,保存成功后清原生 Token,失败回滚可复用旧 Token
const switchStore = new Map();
resetGlobalApiSandbox(switchStore);
setupTwoLedgers();
backupSandbox.localStorage = mockLocalStorage(switchStore);
vm.runInContext("globalApiCfgCache = { enabled: true, port: 18765 }; persistGlobalApiCfg();", backupSandbox);
const tokSwitch = 'token-global-switch-' + 'f'.repeat(20);
backupSandbox.nativeSecrets.local_api_token = tokSwitch;
let apiStopCalls = 0; let apiStartCalls = [];
backupSandbox.window = { scrollTo: function(){}, LizhiNative: Object.assign({}, backupSandbox.window.LizhiNative, {
  startLocalApi: function(port, token){ apiStartCalls.push([port, token]); return '{"ok":true}'; },
  stopLocalApi: function(){ apiStopCalls++; },
  localApiStatus: function(){ return '{"running":true,"port":18765}'; }
}) };
assert.strictEqual(backupSandbox.switchLedger('l_b'), true);
assert.deepStrictEqual(plain(backupSandbox.apiCfg()), { enabled: true, port: 18765 }, '切账本不应改变全局 API 配置');
assert.strictEqual(apiStopCalls, 0, '切账本不应停本地 API 服务');
assert.strictEqual(backupSandbox.createLedger('新账本2', 'daily'), true);
assert.deepStrictEqual(plain(backupSandbox.apiCfg()), { enabled: true, port: 18765 }, '新建账本不应复制/重置 API 配置');
assert.strictEqual(backupSandbox.state.meta.api, undefined, '新建账本 meta 不应含 api 配置');
const createdId = backupSandbox.state.activeLedgerId;
assert.strictEqual(backupSandbox.deleteLedger(createdId), true);
assert.deepStrictEqual(plain(backupSandbox.apiCfg()), { enabled: true, port: 18765 }, '删账本不应改变全局 API 配置');
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokSwitch, '切/新建/删账本不应改变原生 Token');
assert.strictEqual(apiStopCalls, 0, '删账本不应停本地 API 服务');
const prevCfgForClear = backupSandbox.apiStopAndClearGlobalCfg();
assert.strictEqual(apiStopCalls, 1, '清空数据应停本地 API 服务');
assert.deepStrictEqual(plain(prevCfgForClear), { enabled: true, port: 18765 });
assert.strictEqual(backupSandbox.apiCfg().enabled, false);
assert.strictEqual(switchStore.has('lizi_local_api_v1'), false, '清空后全局配置 key 应删除');
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, tokSwitch, '清空保存成功前不应清原生 Token,回滚需复用');
backupSandbox.apiRestoreGlobalCfg(prevCfgForClear);
assert.deepStrictEqual(plain(backupSandbox.apiCfg()), { enabled: true, port: 18765 }, '清空保存失败回滚应恢复配置');
assert.deepStrictEqual(apiStartCalls[apiStartCalls.length - 1], [18765, ''], '回滚应以原生 Token 重启服务,JS 不传明文');
// 清空保存成功后:停服清配置 + 清原生 Token
backupSandbox.apiStopAndClearGlobalCfg();
assert.strictEqual(apiStopCalls, 2);
assert.strictEqual(backupSandbox.apiClearStoredToken(), true);
assert.strictEqual(backupSandbox.nativeSecrets.local_api_token, undefined, '清空保存成功后应清除原生 Token');
// pending Token 清空回滚:保存失败时 pending 明文随配置一并恢复,不丢失
vm.runInContext("legacyApiTokenPending = '" + tokSwitch + "'; globalApiCfgCache = { enabled: true, port: 18765 }; persistGlobalApiCfg();", backupSandbox);
const prevPending = backupSandbox.apiStopAndClearGlobalCfg();
assert.strictEqual(switchStore.has('lizi_local_api_v1'), false);
backupSandbox.apiRestoreGlobalCfg(prevPending);
assert.strictEqual(vm.runInContext('legacyApiTokenPending', backupSandbox), tokSwitch, '回滚应恢复 pending Token');
assert.strictEqual(JSON.parse(switchStore.get('lizi_local_api_v1')).token, tokSwitch);
// apiInit 对齐:已禁用但服务在跑 -> 停服
vm.runInContext("legacyApiTokenPending = ''; globalApiCfgCache = { enabled: false, port: 18765 };", backupSandbox);
backupSandbox.apiInit();
assert.strictEqual(apiStopCalls, 4, '配置已禁用但服务在跑时 apiInit 应停服');
assert(html.includes('apiStopAndClearGlobalCfg()') && html.includes('apiClearStoredToken()') && html.includes('关闭本地 API 服务、清除其 Token'), '清空数据入口应停服清配置清 Token 且文案一致');

// 13.3 loadState 完整清洗:非法 type/金额/日期/id 丢弃计数,合法保留,原始数据隔离
const dirtyRaw = JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [
    { id: 'l_a', name: 'A', icon: '🏠', template: 'daily', budget: 'bad-budget', meta: { evilField: '<img src=x onerror=1>', lastPay: 'evil', alertState: { month: 'bad', total: { '80': true, x: true }, cat: { food: { '100': true } } } }, records: [
      { id: 'ok1', type: 'expense', amount: 1200, cat: 'food', date: '2026-12-01', time: '12:30', note: '午餐', pay: 'wechat', source: 'api', createdAt: 1700000000000 },
      { id: 'ok2', type: 'transfer', amount: 5000, cat: 'transfer', date: '2026-12-02', fromAcct: '卡A', toAcct: '卡B' },
      { id: 'ok3', type: 'income', amount: 9000000000000, cat: '"><svg onload=1>', date: '2024-02-29', note: 'x'.repeat(100) },
      { id: 'bad_type', type: 'expense"><img src=x onerror=1>', amount: 100, cat: 'food', date: '2026-12-01' },
      { id: 'bad_float', type: 'expense', amount: 12.5, cat: 'food', date: '2026-12-01' },
      { id: 'bad_neg', type: 'expense', amount: -100, cat: 'food', date: '2026-12-01' },
      { id: 'bad_str', type: 'expense', amount: '100', cat: 'food', date: '2026-12-01' },
      { id: 'bad_huge', type: 'expense', amount: 9000000000001, cat: 'food', date: '2026-12-01' },
      { id: 'bad_date', type: 'expense', amount: 100, cat: 'food', date: '2026-02-30' },
      { id: 'bad_date2', type: 'expense', amount: 100, cat: 'food', date: '2026/12/01' },
      { id: 'ok1', type: 'expense', amount: 999, cat: 'food', date: '2026-12-03' },
      { id: 'bad id!', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01' },
      null
    ] },
    { id: 'l_a', name: '重复ID账本', records: [{ id: 'ok_dup_ledger', type: 'expense', amount: 100, cat: 'food', date: '2026-12-01' }], meta: {} }
  ]
});
const dirtyStore = new Map([['lizi_ledger_v1', dirtyRaw]]);
resetGlobalApiSandbox(dirtyStore);
const dirtyState = backupSandbox.loadState();
assert.deepStrictEqual(plain(dirtyState.records.map(function(r){ return r.id; })), ['ok1', 'ok2', 'ok3'], '合法记录应保留,非法 type/金额/日期/重复id 应丢弃');
assert.strictEqual(dirtyState.records[0].source, 'api', '合法 source=api 不应被改写');
assert.strictEqual(dirtyState.records[2].cat, 'other', '非法 cat 应归 other');
assert.strictEqual(dirtyState.records[2].note.length, 40, '超长 note 应截断');
assert.strictEqual(dirtyState.ledgers.length, 2, '重复账本 id 应修复保留而非丢整账本');
assert.notStrictEqual(dirtyState.ledgers[1].id, 'l_a');
assert.strictEqual(dirtyState.ledgers[1].records.length, 1);
assert.strictEqual(dirtyState.budget, 0, '非法预算应归 0');
assert.strictEqual(dirtyState.meta.evilField, undefined, '未知 meta 字段应被白名单清除');
assert.strictEqual(dirtyState.meta.lastPay, '', '非法 lastPay 应清除');
assert.deepStrictEqual(plain(dirtyState.meta.alertState), { month: '', total: { '80': true }, cat: { food: { '100': true } } });
assert.strictEqual(backupSandbox.corruptStateNotice.partial, true);
assert.strictEqual(backupSandbox.corruptStateNotice.dropped, 10, '非法条目应计数: ' + backupSandbox.corruptStateNotice.dropped);
assert(backupSandbox.corruptStateNotice.repaired >= 2, '预算/账本id 修复应计数');
assert.strictEqual(dirtyStore.get(backupSandbox.corruptStateNotice.key), dirtyRaw, '清洗丢弃时原始数据应隔离保留');
// 合法旧数据不误杀:空 time、无 createdAt、_timeAuto 保留且不触发隔离
const cleanOldRaw = JSON.stringify({
  version: 4, activeLedgerId: 'l_a',
  ledgers: [{ id: 'l_a', name: 'A', records: [
    { id: 'old1', type: 'expense', amount: 100, cat: 'food', date: '2020-01-01', time: '', note: '旧记录', _timeAuto: true }
  ], budget: 100000, meta: {} }]
});
const cleanOldStore = new Map([['lizi_ledger_v1', cleanOldRaw]]);
resetGlobalApiSandbox(cleanOldStore);
const cleanOldState = backupSandbox.loadState();
assert.strictEqual(cleanOldState.records.length, 1);
assert.strictEqual(cleanOldState.records[0].time, '');
assert.strictEqual(cleanOldState.records[0].createdAt, 0);
assert.strictEqual(cleanOldState.records[0]._timeAuto, true);
assert.strictEqual(backupSandbox.corruptStateNotice, null, '合法旧数据不应触发损坏隔离');

// 13.4 去 CDN + CSP:应用脚本无远程脚本回退(内嵌库默认字符串与汇率原生数据源不在此列)
['loadScript', 'OCR_HOSTS', 'createWorkerOnHost', 'fastly.jsdelivr', 'cdnjs.cloudflare.com', 'unpkg.com', 'tesseract.js@', 'pdf.worker.min.js'].forEach(function(bad){
  assert.strictEqual(appScript.includes(bad), false, '应用脚本不应残留 CDN 回退: ' + bad);
});
assert(html.includes('内置 OCR 引擎没有加载成功'), 'OCR 内嵌缺失应明确报错');
assert(html.includes('内置离线识别资源缺失'), 'OCR Worker 内嵌缺失应明确报错');
assert(html.includes('内置 PDF 解析组件缺失'), 'PDF Worker 内嵌缺失应明确报错');
assert(html.includes("default-src 'none'"), 'CSP 应 default-src none 兜底');
assert(html.includes("script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:"), 'CSP script 仅内嵌+WASM+blob');
assert(html.includes("style-src 'unsafe-inline'"), 'CSP style 仅内嵌');
assert(html.includes('img-src blob: data:'), 'CSP img 仅 blob 预览与 data 头像');
assert(html.includes('worker-src blob:'), 'CSP worker 仅 blob 内嵌 Worker');
assert(html.includes('connect-src https: blob: data:'), 'CSP connect 仅 https 直连与 blob/data');
assert(html.includes("frame-src 'none'") && html.includes("font-src 'none'") && html.includes("manifest-src 'none'"), 'CSP 应拒绝 frame/font/manifest');
console.log('HTML global-api/cdn/csp/loadstate checks passed');
// 14. 全量审核 Top5 第2/4项：云密钥/API Token 迁 Keystore（mock 桥）+ 桥防线静态断言
(function(){
  const store = new Map();
  const secretSandbox = {
    console, setTimeout, clearTimeout, URL,
    toasts: [],
    localStorage: {
      get length(){ return store.size; },
      key: function(i){ return Array.from(store.keys())[i] || null; },
      getItem: function(k){ return store.has(k) ? store.get(k) : null; },
      setItem: function(k, v){ store.set(k, String(v)); },
      removeItem: function(k){ store.delete(k); }
    }
  };
  secretSandbox.window = secretSandbox;
  secretSandbox.state = {
    activeLedgerId: 'l1',
    meta: {
      cloudOcr: { enabled: true, provider: 'baidu', baiduApiKey: 'BAIDU-API-KEY-PLAIN', baiduSecretKey: 'BAIDU-SECRET-PLAIN', baiduVariant: 'general_basic', tencentSecretId: '', tencentSecretKey: '', tencentRegion: 'ap-guangzhou', customUrl: '', customKey: '' },
      api: { enabled: true, port: 18765, token: 'f'.repeat(64) }
    },
    ledgers: []
  };
  secretSandbox.state.ledgers = [
    { id: 'l1', meta: secretSandbox.state.meta },
    { id: 'l2', meta: { cloudOcr: { provider: 'tencent', tencentSecretId: 'TENCENT-ID-PLAIN', tencentSecretKey: 'TENCENT-KEY-PLAIN', customKey: 'CUSTOM-TOKEN-PLAIN' }, api: { enabled: false, port: 18765, token: 'short' } } }
  ];
  store.set('lizi_ledger_corrupt_1', JSON.stringify({ meta: { cloudOcr: { baiduSecretKey: 'BAIDU-SECRET-PLAIN' }, api: { token: 'f'.repeat(64) } } }));
  const nativeSecrets = {};
  const ocrCalls = [];
  secretSandbox.LizhiNative = {
    saveNamedSecret: function(name, value){ nativeSecrets[name] = value; return true; },
    hasNamedSecret: function(name){ return !!nativeSecrets[name]; },
    clearNamedSecret: function(name){ delete nativeSecrets[name]; return true; },
    baiduOcrRequestAsync: function(id, variant, body, ms){ ocrCalls.push({ kind: 'baidu', variant, body, ms }); secretSandbox.window.__liziCloudResponse(id); },
    tencentOcrRequestAsync: function(id, region, body, ms){ ocrCalls.push({ kind: 'tencent', region, body, ms }); secretSandbox.window.__liziCloudResponse(id); },
    customOcrRequestAsync: function(id, url, body, ms){ ocrCalls.push({ kind: 'custom', url, body, ms }); secretSandbox.window.__liziCloudResponse(id); },
    takeCloudResponse: function(){
      return JSON.stringify({ ok: true, status: 200, body: JSON.stringify({
        words_result: [{ words: '午餐 25.00' }],
        Response: { TextDetections: [{ DetectedText: '午餐 25.00' }] },
        text: '午餐 25.00'
      }) });
    },
    approveCloudOcrHost: function(){ return true; },
    getApprovedCloudOcrHost: function(){ return ''; }
  };
  secretSandbox.esc = function(v){ return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); };
  secretSandbox.own = function(o, k){ return Object.prototype.hasOwnProperty.call(o, k); };
  secretSandbox.toast = function(msg){ secretSandbox.toasts.push(msg); };
  secretSandbox.savedJson = '';
  secretSandbox.save = function(){ secretSandbox.savedJson = JSON.stringify(secretSandbox.state); return true; };
  vm.createContext(secretSandbox);
  vm.runInContext([
    extractConst(appScript, 'CLOUD_PROVIDERS'),
    extractConst(appScript, 'CORRUPT_STORE_PREFIX'),
    extractConst(appScript, 'GLOBAL_API_CFG_KEY'),
    'var globalApiCfgCache = null; var globalApiCfgDirty = false; var legacyApiTokenPending = "";',
    extractFunction(appScript, 'sanitizeApiCfgValue'),
    extractFunction(appScript, 'persistGlobalApiCfg'),
    extractFunction(appScript, 'legacyApiTokenValue'),
    extractFunction(appScript, 'migrateLegacyApiTokenToNative'),
    extractFunction(appScript, 'cloudProviderName'),
    extractFunction(appScript, 'getCloudCfg'),
    appScript.slice(appScript.indexOf('const CLOUD_SECRET_FIELDS'), appScript.indexOf('function nativeSecretBridge')),
    extractFunction(appScript, 'nativeSecretBridge'),
    extractFunction(appScript, 'cloudSecureAvailable'),
    extractFunction(appScript, 'cloudHasSecret'),
    extractFunction(appScript, 'cloudLegacyPlaintextFields'),
    extractFunction(appScript, 'scrubLegacySecretText'),
    extractFunction(appScript, 'listCorruptQuarantineKeys'),
    extractFunction(appScript, 'scrubQuarantineSecrets'),
    extractFunction(appScript, 'migrateLegacySecretsToNative'),
    extractFunction(appScript, 'cloudCfgReady'),
    extractFunction(appScript, 'cloudCfgMissingHint'),
    appScript.slice(appScript.indexOf('const liziCloudPending'), appScript.indexOf('function nativeAiRequest')),
    extractFunction(appScript, 'cloudExtractCustomText'),
    'async ' + extractFunction(appScript, 'cloudOcrBaidu'),
    'async ' + extractFunction(appScript, 'cloudOcrTencent'),
    'async ' + extractFunction(appScript, 'cloudOcrCustom'),
    'async ' + extractFunction(appScript, 'cloudOcrRequest'),
    extractFunction(appScript, 'approvedHostRowHTML'),
    extractFunction(appScript, 'cloudCardHTML')
  ].join('\n'), secretSandbox);

  const stats = secretSandbox.migrateLegacySecretsToNative();
  assert.strictEqual(stats.failed, 0);
  assert.strictEqual(nativeSecrets.baidu_api_key, 'BAIDU-API-KEY-PLAIN');
  assert.strictEqual(nativeSecrets.baidu_secret_key, 'BAIDU-SECRET-PLAIN');
  assert.strictEqual(nativeSecrets.tencent_secret_id, 'TENCENT-ID-PLAIN');
  assert.strictEqual(nativeSecrets.custom_ocr_key, 'CUSTOM-TOKEN-PLAIN');
  assert.strictEqual(nativeSecrets.local_api_token, 'f'.repeat(64));
  const stateJson = JSON.stringify(secretSandbox.state);
  ['BAIDU-API-KEY-PLAIN', 'BAIDU-SECRET-PLAIN', 'TENCENT-ID-PLAIN', 'TENCENT-KEY-PLAIN', 'CUSTOM-TOKEN-PLAIN', 'f'.repeat(64)]
    .forEach(function(v){ assert(!stateJson.includes(v), 'state must not retain plaintext secret: ' + v); });
  assert(!secretSandbox.savedJson.includes('BAIDU-SECRET-PLAIN'), 'saved state must not contain plaintext');
  assert(!String(store.get('lizi_ledger_corrupt_1')).includes('BAIDU-SECRET-PLAIN'), 'quarantine copy must be scrubbed');
  assert(!String(store.get('lizi_ledger_corrupt_1')).includes('f'.repeat(64)), 'quarantine copy must not retain api token');
  assert.strictEqual(secretSandbox.cloudCfgReady(), true, 'baidu ready via native has-check');

  // 设置页不回填明文
  const card = secretSandbox.cloudCardHTML();
  assert(!card.includes('BAIDU-API-KEY-PLAIN') && !card.includes('BAIDU-SECRET-PLAIN'), 'settings must not refill plaintext');
  assert(card.includes('已安全保存') && card.includes('data-cloud-secret="baiduApiKey"'));
  assert(card.includes('data-action="cloud-save-secrets"') && card.includes('data-action="cloud-clear-secrets"'));

  // 云请求只传图片/地址，不带任何密钥明文
  return (async function(){
    const t1 = await secretSandbox.cloudOcrRequest('QUJD');
    assert(t1.includes('午餐'));
    secretSandbox.state.meta.cloudOcr.provider = 'tencent';
    const t2 = await secretSandbox.cloudOcrRequest('QUJD');
    assert(t2.includes('午餐'));
    secretSandbox.state.meta.cloudOcr.provider = 'custom';
    secretSandbox.state.meta.cloudOcr.customUrl = 'https://ocr.example.com/ocr';
    const t3 = await secretSandbox.cloudOcrRequest('QUJD');
    assert(t3.includes('午餐'));
    const callsJson = JSON.stringify(ocrCalls);
    ['BAIDU', 'TENCENT', 'CUSTOM-TOKEN', 'Authorization', 'Bearer', 'client_secret', 'SecretKey']
      .forEach(function(v){ assert(!callsJson.includes(v), 'JS cloud payload must not contain: ' + v); });
    assert.strictEqual(ocrCalls[0].kind, 'baidu');
    assert.strictEqual(ocrCalls[1].kind, 'tencent');
    assert.strictEqual(ocrCalls[2].kind, 'custom');

    // 独立 HTML 版降级：无桥禁用云 OCR，不走 fetch，旧明文保留并提示
    secretSandbox.LizhiNative = undefined;
    store.set('lizi_ledger_corrupt_2', JSON.stringify({ meta: { cloudOcr: { baiduSecretKey: 'STANDALONE-SECRET' }, api: { token: 'y'.repeat(64) } } }));
    secretSandbox.migrateLegacySecretsToNative();
    assert(!String(store.get('lizi_ledger_corrupt_2')).includes('STANDALONE-SECRET'), 'standalone quarantine copy must be scrubbed');
    assert(!String(store.get('lizi_ledger_corrupt_2')).includes('y'.repeat(64)), 'standalone quarantine copy must not retain api token');
    secretSandbox.state.meta.cloudOcr.provider = 'baidu';
    secretSandbox.state.meta.cloudOcr.baiduApiKey = 'LEGACY-PLAIN';
    assert.strictEqual(secretSandbox.cloudSecureAvailable(), false);
    assert.strictEqual(secretSandbox.cloudCfgReady(), false);
    assert(/Android App/.test(secretSandbox.cloudCfgMissingHint()));
    await assert.rejects(secretSandbox.cloudOcrRequest('QUJD'), /Android App/);
    const standaloneCard = secretSandbox.cloudCardHTML();
    assert(standaloneCard.includes('独立 HTML 版不支持云端 OCR'));
    assert(!standaloneCard.includes('LEGACY-PLAIN'), 'standalone settings must not refill plaintext either');
    assert(standaloneCard.includes('data-action="cloud-clear-legacy"'), 'legacy plaintext must have explicit clear entry');
    console.log('HTML cloud secret keystore checks passed');
  })();
})().then(function(){
  // 桥防线与原生注入静态断言
  const java = require('fs').readFileSync(require('path').join(__dirname, '..', 'app/src/main/java/com/lizi/ledger/MainActivity.java'), 'utf8');
  ['saveNamedSecret', 'hasNamedSecret', 'clearNamedSecret', 'regenerateLocalApiToken',
   'baiduOcrRequestAsync', 'tencentOcrRequestAsync', 'customOcrRequestAsync',
   'MAX_CLOUD_REQUEST_BODY_CHARS', 'MAX_EXPORT_CONTENT_CHARS', 'allowBridgeCall',
   'safeExportMime', 'MIN_LOCAL_API_TOKEN_CHARS = 32', 'token_too_short']
    .forEach(function(v){ assert(java.includes(v), 'MainActivity missing bridge guardrail: ' + v); });
  assert(!/public String (get|read)NamedSecret/.test(java), 'bridge must not expose secret readback');
  assert(html.includes("clearNamedSecret('local_api_token')"), 'clear-data must clear native token');
  assert(!html.includes('client_secret='), 'JS must not assemble baidu secret into URL');
  assert(!html.includes('cloudTencentHeaders'), 'JS TC3 signing with plaintext secret must be removed');
  assert(!html.includes("headers['Authorization'] = 'Bearer ' + key"), 'JS must not assemble custom OCR Authorization');
  console.log('HTML bridge guardrail checks passed');
}).catch(function(e){ console.error(e && (e.stack || e.message || e)); process.exit(1); });
