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

// 本地 API：金额转换 / 查询串解析 / 工具清单 / 路由分发
const apiSandbox = {};
vm.createContext(apiSandbox);
vm.runInContext([
  'const API_MAX_CENTS = 9000000000000;',
  extractFunction(appScript, 'apiYuanToCents'),
  extractFunction(appScript, 'apiParseQuery'),
  extractFunction(appScript, 'liziApiTools'),
  extractFunction(appScript, 'apiHandleRequest'),
  'function apiRunTool(name, args){ return { ok: true, stub: name, args: args || {} }; }'
].join('\n'), apiSandbox);
assert.strictEqual(apiSandbox.apiYuanToCents(25.5), 2550);
assert.strictEqual(apiSandbox.apiYuanToCents('0.01'), 1);
assert.strictEqual(apiSandbox.apiYuanToCents(0), null);
assert.strictEqual(apiSandbox.apiYuanToCents(-3), null);
assert.strictEqual(apiSandbox.apiYuanToCents('abc'), null);
assert.strictEqual(apiSandbox.apiYuanToCents(true), null);
assert.strictEqual(apiSandbox.apiYuanToCents(1e13), null);
assert.deepStrictEqual(JSON.parse(JSON.stringify(apiSandbox.apiParseQuery('month=2026-12&q=%E5%8D%88%E9%A4%90&limit=10'))), { month: '2026-12', q: '午餐', limit: '10' });
const toolList = JSON.parse(JSON.stringify(apiSandbox.liziApiTools()));
assert.ok(toolList.length >= 8, 'expected at least 8 API tools');
assert.strictEqual(new Set(toolList.map(t => t.name)).size, toolList.length, 'tool names must be unique');
for (const t of toolList) {
  assert.ok(t.name && t.description && t.inputSchema && t.inputSchema.type === 'object', 'tool schema missing for ' + t.name);
}
const toolsRes = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('GET', '/api/tools', '', '')));
assert.strictEqual(toolsRes.ok, true);
assert.strictEqual(toolsRes.data.tools.length, toolList.length);
const statusRes = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('GET', '/api/status', '', '')));
assert.strictEqual(statusRes.stub, 'get_status');
const callRes = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('POST', '/api/call', '', '{"tool":"get_summary","args":{"month":"2026-12"}}')));
assert.strictEqual(callRes.stub, 'get_summary');
assert.strictEqual(callRes.args.month, '2026-12');
const nf = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('GET', '/api/not-exist', '', '')));
assert.strictEqual(nf.ok, false);
assert.strictEqual(nf.status, 404);
const badJson = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('POST', '/api/records', '', '{bad')));
assert.strictEqual(badJson.ok, false);
assert.strictEqual(badJson.error, 'invalid_json');
const noTool = JSON.parse(JSON.stringify(apiSandbox.apiHandleRequest('POST', '/api/call', '', '{}')));
assert.strictEqual(noTool.error, 'missing_tool');

console.log('HTML utility checks passed');
// 数据丢失回归测试：备份字段恢复/元数据清洗、导入事务与保存失败回滚。
const backupSandbox = { console: { warn(){}, log(){} } };
backupSandbox.saveCalls = [];
backupSandbox.failSave = false;
backupSandbox.toasts = [];
backupSandbox.renderCalls = 0;
backupSandbox.nativeExport = null;
backupSandbox.window = { LizhiNative: { exportBackup: function(name, json){ backupSandbox.nativeExport = json; } } };
backupSandbox.ymd = function(){ return '2026-12-28'; };
backupSandbox.guessCatIcon = function(){ return ''; };
backupSandbox.catAvatarSvg = function(){ return '<svg></svg>'; };
backupSandbox.save = function(opts){
  backupSandbox.saveCalls.push(!!(opts && opts.silent));
  return !backupSandbox.failSave;
};
backupSandbox.toast = function(msg){ backupSandbox.toasts.push(String(msg)); };
backupSandbox.render = function(){ backupSandbox.renderCalls++; };

vm.createContext(backupSandbox);
vm.runInContext([
  extractConst(appScript, 'SAFE_ID_RE'),
  extractConst(appScript, 'CUSTOM_CAT_COLORS'),
  extractConst(appScript, 'DEFAULT_HOME_MODULES'),
  extractConst(appScript, 'SRC_PRESET'),
  extractConst(appScript, 'own'),
  'const HOME_MODULES = ["overview","periods","recent","daily","category","budget","calendar","top5","monthly"].map(function(id){ return { id: id }; });',
  'const CAT_MAP = { expense: { food: {}, shopping: {} }, income: { salary: {} } };',
  'const PAY_MAP = { wechat:{}, alipay:{}, bankcard:{}, cash:{}, other:{} };',
  'function isPayId(p){ return own(PAY_MAP, p); }',
  extractFunction(appScript, 'isValidImportDate'),
  extractFunction(appScript, 'cleanImportText'),
  extractFunction(appScript, 'normImportId'),
  extractFunction(appScript, 'sanitizeIncomeGoalValue'),
  extractFunction(appScript, 'sanitizeHomeModulesValue'),
  extractFunction(appScript, 'isDefaultHomeModules'),
  extractFunction(appScript, 'getCards'),
  extractFunction(appScript, 'isCardAcct'),
  extractFunction(appScript, 'rememberCard'),
  extractFunction(appScript, 'getCustomCats'),
  extractFunction(appScript, 'getHiddenCats'),
  extractFunction(appScript, 'catExists'),
  extractFunction(appScript, 'upgradeLegacyCatIcons'),
  extractFunction(appScript, 'exportData'),
  extractFunction(appScript, 'mergeBackupObject'),
].join('\n'), backupSandbox);

function resetBackupSandbox() {
  backupSandbox.state = {
    records: [],
    budget: 0,
    meta: {
      cards: [],
      customCats: { expense: [], income: [] },
      hiddenCats: { expense: [], income: [] },
      homeModules: ['overview', 'periods', 'recent', 'daily', 'category', 'budget'],
      incomeGoal: 0,
      api: { enabled: true, port: 18765, token: 'secret-token' }
    }
  };
  backupSandbox.saveCalls = [];
  backupSandbox.failSave = false;
  backupSandbox.toasts = [];
  backupSandbox.renderCalls = 0;
  backupSandbox.nativeExport = null;
}

// 1. 导出备份包含收入目标和首页布局，且不泄露本地 API Token
resetBackupSandbox();
backupSandbox.state.meta.incomeGoal = 12300;
backupSandbox.state.meta.homeModules = ['overview', 'category', 'budget'];
backupSandbox.state.records = [{ id: 'r1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-20', time: '12:00', note: '', remark: '', pay: '', payAcct: '', source: 'manual', createdAt: 1, extId: '', extId2: '' }];
vm.runInContext('exportData();', backupSandbox);
assert.ok(backupSandbox.nativeExport, 'exportData should emit JSON');
const exported = JSON.parse(backupSandbox.nativeExport);
assert.strictEqual(exported.version, 4);
assert.strictEqual(exported.incomeGoal, 12300);
assert.deepStrictEqual(exported.homeModules, ['overview', 'category', 'budget']);
assert.ok(!JSON.stringify(exported).includes('secret-token'), 'backup must not contain api token');
assert.strictEqual(exported.records.length, 1);

// 2. 清洗函数拒绝畸形值
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue(12300), 12300);
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue(12.6), 13);
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue(-1), null);
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue('12300'), null);
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue(Infinity), null);
assert.strictEqual(backupSandbox.sanitizeIncomeGoalValue(9000000000001), null);
assert.strictEqual(backupSandbox.sanitizeHomeModulesValue('bad'), null);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.sanitizeHomeModulesValue(['bogus', 'overview', 'overview', 'category']))), ['overview', 'category']);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.sanitizeHomeModulesValue([]))), []);

// 3. 完整备份恢复：字段保留、记录清洗/更新、总额与数量限制、API 配置不被覆盖
resetBackupSandbox();
backupSandbox.state.budget = 0;
backupSandbox.state.records = [{ id: 'r1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-19', time: '12:00', note: '旧记录', remark: '', pay: 'cash', payAcct: '', source: 'manual', createdAt: 1, extId: '', extId2: '' }];
const richBackup = {
  app: '栗子记账',
  version: 4,
  budget: 800000,
  incomeGoal: 12300,
  homeModules: ['overview', 'category', 'budget'],
  cards: ['招商银行储蓄卡(8888)', 123, ' 招商银行储蓄卡(8888) '],
  customCats: {
    expense: [
      { id: 'cat_milk', name: '奶茶', icon: '🧋', color: '#7C6BFF' },
      { id: '__proto__', name: '坏分类', icon: '💥' },
      { id: 'cat_xss', name: '恶意', icon: '💥', iconSvg: 'data:image/svg+xml,<svg onload=alert(1)>' }
    ],
    income: []
  },
  hiddenCats: { expense: ['food', 'food', 'not_exist'], income: [] },
  meta: { api: { enabled: true, port: 19999, token: 'evil-token' } },
  records: [
    { id: 'r1', type: 'expense', amount: 1234, cat: 'food', date: '2026-12-20', time: '12:30', note: '午餐', pay: 'wechat', payAcct: '零钱', source: 'manual', createdAt: 1700000000000 },
    { id: 'r2', type: 'transfer', amount: 5000, cat: 'transfer', date: '2026-12-21', time: '09:00', fromAcct: '招商银行储蓄卡(8888)', toAcct: '工商银行储蓄卡(6666)', source: 'manual' },
    { id: 'r_bad_amount', type: 'expense', amount: '100', cat: 'food', date: '2026-12-22', time: '10:00' },
    { id: 'r_bad_date', type: 'expense', amount: 100, cat: 'food', date: '2026-02-30', time: '10:00' }
  ]
};
backupSandbox.backupInput = richBackup;
const richResult = JSON.parse(JSON.stringify(vm.runInContext('mergeBackupObject(backupInput)', backupSandbox)));
assert.deepStrictEqual(richResult, { added: 1, updated: 1 });
assert.strictEqual(backupSandbox.state.records.length, 2);
assert.strictEqual(backupSandbox.state.records[0].amount, 1234);
assert.strictEqual(backupSandbox.state.records[1].type, 'transfer');
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 12300);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.homeModules)), ['overview', 'category', 'budget']);
assert.strictEqual(backupSandbox.state.budget, 800000);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.cards)), ['招商银行储蓄卡(8888)', '工商银行储蓄卡(6666)']);
assert.strictEqual(backupSandbox.state.meta.customCats.expense.length, 2);
assert.strictEqual(backupSandbox.state.meta.customCats.expense[0].id, 'cat_milk');
assert.strictEqual(backupSandbox.state.meta.customCats.expense[1].iconSvg, undefined);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.hiddenCats.expense)), ['food']);
assert.strictEqual(backupSandbox.state.meta.api.token, 'secret-token');
assert.deepStrictEqual(backupSandbox.saveCalls, [true]);
assert.strictEqual(backupSandbox.renderCalls, 1);
assert.ok(backupSandbox.toasts[0].includes('导入完成'));

// 4. 已有自定义首页布局时不被备份覆盖；收入目标仍可恢复；meta 中的 api 不会写入
resetBackupSandbox();
backupSandbox.state.meta.homeModules = ['recent', 'overview'];
backupSandbox.state.meta.incomeGoal = 500;
backupSandbox.backupInput = {
  app: '栗子记账', version: 4, incomeGoal: 9000,
  homeModules: ['category', 'budget'],
  meta: { api: { enabled: true, token: 'evil-token' }, incomeGoal: 9000, homeModules: ['category', 'budget'] },
  records: []
};
vm.runInContext('mergeBackupObject(backupInput)', backupSandbox);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.homeModules)), ['recent', 'overview']);
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 9000);
assert.strictEqual(backupSandbox.state.meta.api.token, 'secret-token');

// 5. 无顶层字段时兼容读取 meta.incomeGoal / meta.homeModules，但不读取 meta.api
resetBackupSandbox();
backupSandbox.backupInput = {
  app: '栗子记账', version: 3,
  meta: { incomeGoal: 6600, homeModules: ['overview', 'budget'], api: { enabled: true, token: 'evil' } },
  records: []
};
vm.runInContext('mergeBackupObject(backupInput)', backupSandbox);
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 6600);
assert.deepStrictEqual(JSON.parse(JSON.stringify(backupSandbox.state.meta.homeModules)), ['overview', 'budget']);
assert.strictEqual(backupSandbox.state.meta.api.token, 'secret-token');

// 6. 保存失败时整次导入回滚，不提示成功、不渲染半成品状态
resetBackupSandbox();
backupSandbox.state.records = [{ id: 'r0', type: 'expense', amount: 100, cat: 'food', date: '2026-12-19', time: '12:00', note: '原记录', remark: '', pay: 'cash', payAcct: '', source: 'manual', createdAt: 1, extId: '', extId2: '' }];
backupSandbox.state.meta.incomeGoal = 100;
backupSandbox.backupInput = { incomeGoal: 9000, homeModules: ['overview', 'budget'], records: [{ id: 'r_new', type: 'expense', amount: 200, cat: 'food', date: '2026-12-20', time: '12:00' }] };
const beforeSaveFail = JSON.stringify(backupSandbox.state);
backupSandbox.failSave = true;
let saveFailErr = null;
try { vm.runInContext('mergeBackupObject(backupInput)', backupSandbox); } catch (e) { saveFailErr = e; }
assert.ok(saveFailErr && saveFailErr.message.includes('保存失败'));
assert.strictEqual(JSON.stringify(backupSandbox.state), beforeSaveFail);
assert.strictEqual(backupSandbox.toasts.length, 0);
assert.strictEqual(backupSandbox.renderCalls, 0);
assert.deepStrictEqual(backupSandbox.saveCalls, [true]);

// 7. 合并后超过 50000 条记录时整体回滚
resetBackupSandbox();
backupSandbox.state.records = Array.from({ length: 49999 }, function(_, i){
  return { id: 'old_' + i, type: 'expense', amount: 100, cat: 'food', date: '2026-01-01', time: '12:00', note: '', remark: '', pay: 'cash', payAcct: '', source: 'manual', createdAt: 1, extId: '', extId2: '' };
});
backupSandbox.state.meta.incomeGoal = 777;
backupSandbox.backupInput = {
  incomeGoal: 999,
  records: [
    { id: 'new_1', type: 'expense', amount: 100, cat: 'food', date: '2026-12-20', time: '12:00' },
    { id: 'new_2', type: 'expense', amount: 100, cat: 'food', date: '2026-12-20', time: '12:00' }
  ]
};
let tooManyErr = null;
try { vm.runInContext('mergeBackupObject(backupInput)', backupSandbox); } catch (e) { tooManyErr = e; }
assert.ok(tooManyErr && tooManyErr.message.includes('50000'));
assert.strictEqual(backupSandbox.state.records.length, 49999);
assert.strictEqual(backupSandbox.state.meta.incomeGoal, 777);
assert.deepStrictEqual(backupSandbox.toasts, []);
assert.deepStrictEqual(backupSandbox.saveCalls, []);

// 8. 备份文件本身超过 50000 条时直接拒绝且不修改状态
resetBackupSandbox();
const beforeTooLarge = JSON.stringify(backupSandbox.state);
backupSandbox.backupInput = { records: new Array(50001).fill({ id: 'x' }) };
let inputTooLargeErr = null;
try { vm.runInContext('mergeBackupObject(backupInput)', backupSandbox); } catch (e) { inputTooLargeErr = e; }
assert.ok(inputTooLargeErr && inputTooLargeErr.message.includes('50000'));
assert.strictEqual(JSON.stringify(backupSandbox.state), beforeTooLarge);
assert.deepStrictEqual(backupSandbox.saveCalls, []);

// 9. save() 返回保存结果，失败时提示且 silent 模式不提示
const saveSandbox = { console: { warn(){} }, toastEl: { textContent: '', classList: { add(){}, remove(){} } } };
saveSandbox.$ = function(){ return saveSandbox.toastEl; };
saveSandbox.setTimeout = function(){ return 1; };
saveSandbox.clearTimeout = function(){};
saveSandbox.localStorageOk = true;
saveSandbox.storeWrites = 0;
saveSandbox.localStorage = { setItem: function(){ if (!saveSandbox.localStorageOk) throw new Error('QuotaExceededError'); saveSandbox.storeWrites++; } };
vm.createContext(saveSandbox);
vm.runInContext([
  extractConst(appScript, 'STORE_KEY'),
  'let toastTimer = null;',
  extractFunction(appScript, 'toast'),
  extractFunction(appScript, 'save'),
  extractFunction(appScript, 'saveAdd'),
  extractFunction(appScript, 'deleteRecord'),
  'function ymd(){ return "2026-12-28"; }',
  'function hm(){ return "12:00"; }',
  'function uid(){ return "r_new"; }',
  'function isPayId(p){ return ["wechat","alipay","bankcard","cash","other"].indexOf(p) !== -1; }',
  'function catExists(){ return true; }',
  'function rememberCard(a){ if (!a) return; if (!Array.isArray(state.meta.cards)) state.meta.cards = []; if (state.meta.cards.indexOf(a) === -1) state.meta.cards.push(a); }',
  'function recFingerprint(){ return "h:test"; }',
  'function findDuplicateRecord(){ return null; }',
  'function dupMatchLabel(){ return ""; }',
  'function sameCard(a, b){ return String(a || "") === String(b || ""); }',
  'function closeAddSheet(){ closeCalls++; addState = null; }',
  'function render(){ renderCalls++; }',
  'function renderAddSheet(){ renderAddSheetCalls++; }',
  'var ui = {};',
  'var closeCalls = 0; var renderCalls = 0; var renderAddSheetCalls = 0;'
].join('\n'), saveSandbox);
saveSandbox.confirm = function(){ return true; };

function resetSaveSandbox() {
  saveSandbox.localStorageOk = true;
  saveSandbox.storeWrites = 0;
  saveSandbox.closeCalls = 0;
  saveSandbox.renderCalls = 0;
  saveSandbox.renderAddSheetCalls = 0;
  saveSandbox.toastEl.textContent = '';
  saveSandbox.ui = {};
  saveSandbox.state = {
    records: [], budget: 0,
    meta: { cards: [], customCats: { expense: [], income: [] }, hiddenCats: { expense: [], income: [] }, homeModules: ['overview'], incomeGoal: 0 }
  };
  saveSandbox.addState = null;
}

// 10. 保存失败：save 返回 false，且 silent 不弹提示
resetSaveSandbox();
assert.strictEqual(vm.runInContext('save()', saveSandbox), true);
assert.strictEqual(saveSandbox.storeWrites, 1);
saveSandbox.localStorageOk = false;
saveSandbox.toastEl.textContent = '';
assert.strictEqual(vm.runInContext('save({silent:true})', saveSandbox), false);
assert.strictEqual(saveSandbox.toastEl.textContent, '');
assert.strictEqual(vm.runInContext('save()', saveSandbox), false);
assert.ok(saveSandbox.toastEl.textContent.includes('保存失败'));

// 11. saveAdd 新增失败：记录、银行卡、支付偏好回滚，添加弹层保持打开
resetSaveSandbox();
saveSandbox.localStorageOk = false;
saveSandbox.addState = { id: null, type: 'expense', amtStr: '12.50', cat: 'food', date: '2026-12-28', time: '12:00', note: '午餐', remark: '', pay: 'wechat', payAcct: '招商银行储蓄卡(8888)', fromAcct: '', toAcct: '' };
vm.runInContext('saveAdd()', saveSandbox);
assert.strictEqual(saveSandbox.state.records.length, 0);
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.meta.cards)), []);
assert.strictEqual(saveSandbox.state.meta.lastPay, undefined);
assert.strictEqual(saveSandbox.state.meta.lastPayAcct, undefined);
assert.ok(saveSandbox.addState, 'add sheet state should stay open');
assert.strictEqual(saveSandbox.closeCalls, 0);
assert.strictEqual(saveSandbox.renderAddSheetCalls, 1);
assert.ok(saveSandbox.toastEl.textContent.includes('保存失败'));

// 12. saveAdd 编辑失败：原记录和支付偏好完整恢复，不提示成功
resetSaveSandbox();
const originalRec = { id: 'r1', type: 'expense', amount: 500, cat: 'food', date: '2026-12-28', time: '12:00', note: '旧记录', remark: '', pay: 'cash', payAcct: '', source: 'manual', createdAt: 1, extId: 'h:old', extId2: '' };
saveSandbox.state.records = [JSON.parse(JSON.stringify(originalRec))];
saveSandbox.state.meta.cards = ['招商银行储蓄卡(8888)'];
saveSandbox.state.meta.lastPay = 'wechat';
saveSandbox.state.meta.lastPayAcct = '零钱';
saveSandbox.addState = { id: 'r1', type: 'expense', amtStr: '99', cat: 'shopping', date: '2026-12-27', time: '08:00', note: '新记录', remark: '备注', pay: 'bankcard', payAcct: '工商银行储蓄卡(6666)', fromAcct: '', toAcct: '' };
saveSandbox.localStorageOk = false;
vm.runInContext('saveAdd()', saveSandbox);
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.records[0])), originalRec);
assert.deepStrictEqual(JSON.parse(JSON.stringify(saveSandbox.state.meta.cards)), ['招商银行储蓄卡(8888)']);
assert.strictEqual(saveSandbox.state.meta.lastPay, 'wechat');
assert.strictEqual(saveSandbox.state.meta.lastPayAcct, '零钱');
assert.ok(saveSandbox.addState);
assert.strictEqual(saveSandbox.closeCalls, 0);
assert.ok(saveSandbox.toastEl.textContent.includes('保存失败'));

// 13. deleteRecord 保存失败：记录恢复原位，弹层不关闭
resetSaveSandbox();
saveSandbox.state.records = [JSON.parse(JSON.stringify(originalRec))];
saveSandbox.addState = { id: 'r1', type: 'expense', amtStr: '5', cat: 'food', date: '2026-12-28', time: '12:00', note: '旧记录', remark: '', pay: 'cash', payAcct: '', fromAcct: '', toAcct: '' };
saveSandbox.localStorageOk = false;
vm.runInContext('deleteRecord("r1")', saveSandbox);
assert.strictEqual(saveSandbox.state.records.length, 1);
assert.strictEqual(saveSandbox.state.records[0].id, 'r1');
assert.ok(saveSandbox.addState);
assert.strictEqual(saveSandbox.closeCalls, 0);
assert.strictEqual(saveSandbox.renderCalls, 1);
assert.strictEqual(saveSandbox.renderAddSheetCalls, 1);
assert.ok(saveSandbox.toastEl.textContent.includes('保存失败'));

// 14. saveAdd 成功路径仍正常关闭弹层并提示
resetSaveSandbox();
saveSandbox.addState = { id: null, type: 'expense', amtStr: '18.80', cat: 'food', date: '2026-12-28', time: '12:00', note: '晚餐', remark: '', pay: 'wechat', payAcct: '', fromAcct: '', toAcct: '' };
vm.runInContext('saveAdd()', saveSandbox);
assert.strictEqual(saveSandbox.state.records.length, 1);
assert.strictEqual(saveSandbox.state.records[0].amount, 1880);
assert.strictEqual(saveSandbox.closeCalls, 1);
assert.ok(saveSandbox.toastEl.textContent.includes('已记一笔'));
