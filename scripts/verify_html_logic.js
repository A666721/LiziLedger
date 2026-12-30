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
  extractFunction(appScript, 'aaSplitAmounts'),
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
assert.deepStrictEqual(JSON.parse(JSON.stringify(apiSandbox.apiParseQuery('month=2026-12&q=%E5%8D%88%E9%A4%90&limit=10'))), { month: '2026-12', q: '午餐', limit: '10' });
assert.deepStrictEqual(JSON.parse(JSON.stringify(apiSandbox.apiParseQuery('bad%=1&month=2026-12'))), { 'bad%': '1', month: '2026-12' });
const toolList = JSON.parse(JSON.stringify(apiSandbox.liziApiTools()));
assert.ok(toolList.length >= 12, 'expected at least 12 API tools');
assert.strictEqual(new Set(toolList.map(t => t.name)).size, toolList.length, 'tool names must be unique');
for (const t of toolList) {
  assert.ok(t.name && t.description && t.inputSchema && t.inputSchema.type === 'object', 'tool schema missing for ' + t.name);
}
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
  extractFunction(appScript, 'normalizeMetaObject'),
  extractFunction(appScript, 'newLedgerObject'),
  extractFunction(appScript, 'activeLedger'),
  extractFunction(appScript, 'syncActiveLedgerSnapshot'),
  extractFunction(appScript, 'syncStateFromActiveLedger'),
  extractFunction(appScript, 'ledgerById'),
  extractFunction(appScript, 'deepClone'),
  extractFunction(appScript, 'sanitizeImportedRecord'),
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
        { id: 'old_keep', type: 'expense', amount: 800, cat: 'other', date: '2026-12-02' },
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
assert(saveSandbox.toasts.some(function(t){ return t.includes('已移入回收站'); }));

// 8. 本地 API 运行时：非法日期拒绝、账单增删、保存失败回滚、批量请求不丢单/不重复 ID
const apiRuntime = {};
vm.createContext(apiRuntime);
vm.runInContext([
  extractConst(appScript, 'own'),
  extractConst(appScript, 'isPayId'),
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

// 8.4 API Token 必须使用密码学安全随机数；不可用时拒绝生成并保持原 Token
const tokenSandbox = { state: { meta: {} }, toasts: [] };
let nativeStartCalls = 0;
let lastStartedToken = '';
vm.createContext(tokenSandbox);
vm.runInContext('window = globalThis;', tokenSandbox);
tokenSandbox.apiRuntime = { running: false, port: 0 };
tokenSandbox.LizhiNative = {
  localApiStatus: function(){ return '{"running":false}'; },
  stopLocalApi: function(){},
  startLocalApi: function(port, token){ nativeStartCalls++; lastStartedToken = token; return '{"ok":true}'; }
};
tokenSandbox.save = function(){};
tokenSandbox.renderToolPage = function(){};
tokenSandbox.render = function(){};
tokenSandbox.toast = function(msg){ tokenSandbox.toasts.push(msg); };
vm.runInContext([
  extractFunction(appScript, 'apiNewToken'),
  extractFunction(appScript, 'apiEnsureToken'),
  extractFunction(appScript, 'apiNative'),
  extractFunction(appScript, 'apiCfg'),
  extractFunction(appScript, 'apiStartServer'),
  extractFunction(appScript, 'apiRegenToken')
].join('\n'), tokenSandbox);

assert.throws(function(){ tokenSandbox.apiNewToken(); }, /安全随机数/, 'crypto unavailable must throw');
assert.strictEqual(tokenSandbox.apiEnsureToken(), '');
assert.strictEqual(tokenSandbox.state.meta.api.token, '');
let tokenStart = JSON.parse(JSON.stringify(tokenSandbox.apiStartServer()));
assert.strictEqual(tokenStart.ok, false);
assert.strictEqual(tokenStart.error, 'secure_random_unavailable');
assert.strictEqual(nativeStartCalls, 0);

tokenSandbox.state.meta.api.token = 'existing-token-1234567890';
tokenSandbox.state.meta.api.enabled = true;
tokenSandbox.apiRegenToken();
assert.strictEqual(tokenSandbox.state.meta.api.token, 'existing-token-1234567890', 'failed regen must keep old token');
assert(tokenSandbox.toasts.some(function(t){ return t.includes('安全随机数'); }));

tokenSandbox.crypto = {
  getRandomValues: function(bytes){
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 17 + 3) & 255;
    return bytes;
  }
};
const secureToken = tokenSandbox.apiNewToken();
assert(/^[0-9a-f]{64}$/.test(secureToken), 'secure token must be 256-bit hex');
tokenSandbox.state.meta.api.token = '';
tokenStart = JSON.parse(JSON.stringify(tokenSandbox.apiStartServer()));
assert.strictEqual(tokenStart.ok, true);
assert.strictEqual(lastStartedToken, secureToken);
assert.strictEqual(nativeStartCalls, 1);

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
