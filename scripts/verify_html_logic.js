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

console.log('HTML utility checks passed');