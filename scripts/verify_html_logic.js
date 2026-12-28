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