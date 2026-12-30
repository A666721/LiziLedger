#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, '栗子记账.html'), 'utf8');
const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].map(m => m[2]);
const appScript = scripts.find(s => s.includes("const APP_VERSION = '"));
assert(appScript, 'Main application script block not found');

function extractFunction(source, name) {
  const start = source.search(new RegExp('function\\s+' + name + '\\s*\\('));
  assert(start >= 0, `Function ${name} not found`);
  let depth = 0, started = false;
  for (let i = start; i < source.length; i++) {
    if (source[i] === '{') { depth++; started = true; }
    else if (source[i] === '}') { depth--; if (started && depth === 0) return source.slice(start, i + 1); }
  }
  throw new Error(`Unclosed function ${name}`);
}
function extractConst(source, name) {
  const line = source.split('\n').find(l => l.trim().startsWith('const ' + name + ' ='));
  assert(line, `Constant ${name} not found`);
  return line.trim();
}
function extractAsyncFunction(source, name) {
  const fn = extractFunction(source, name);
  assert(fn.startsWith('function '), `Expected function ${name}`);
  return 'async ' + fn;
}

const sandbox = {
  console,
  AbortController,
  setTimeout,
  clearTimeout,
  URL,
  window: {},
  PAY_MAP: { wechat: { name: '微信支付' }, alipay: { name: '支付宝' }, bankcard: { name: '银行卡' }, other: { name: '其他' } },
  CATS: { expense: [{ id: 'food', name: '餐饮' }, { id: 'social', name: '人情' }, { id: 'other', name: '其他' }], income: [{ id: 'other', name: '其他' }] },
  catsFor: function(type){ return sandbox.CATS[type] || []; },
  catById: function(type, id){ return (sandbox.CATS[type] || []).find(c => c.id === id) || null; },
  guessCategory: function(text, type){
    if (/吃|餐|饭/.test(text)) return 'food';
    if (/人情|红包|转给/.test(text)) return 'social';
    return 'other';
  },
  renderOcr: function(){},
  toast: function(){},
  syncOcrDraftToBatchItem: function(){}
};
sandbox.pad = n => String(n).padStart(2, '0');
sandbox.ymd = d => d.getFullYear() + '-' + sandbox.pad(d.getMonth() + 1) + '-' + sandbox.pad(d.getDate());
sandbox.hm = d => sandbox.pad(d.getHours()) + ':' + sandbox.pad(d.getMinutes());
vm.createContext(sandbox);
vm.runInContext([
  extractConst(appScript, 'AI_VISION_DEFAULTS'),
  extractFunction(appScript, 'cleanImportText'),
  extractFunction(appScript, 'sanitizeAiVisionConfig'),
  extractFunction(appScript, 'aiVisionBase'),
  extractFunction(appScript, 'aiVisionModel'),
  extractFunction(appScript, 'aiVisionSecureAvailable'),
  extractFunction(appScript, 'aiHasSavedApiKey'),
  extractFunction(appScript, 'aiVisionCfgReady'),
  extractFunction(appScript, 'aiVisionEndpoint'),
  extractFunction(appScript, 'aiBuildVisionPrompt'),
  extractFunction(appScript, 'aiExtractModelContent'),
  extractFunction(appScript, 'aiExtractApiError'),
  extractFunction(appScript, 'aiParseJsonContent'),
  extractFunction(appScript, 'aiParseVisionResult'),
  extractFunction(appScript, 'aiBuildDraft'),
  extractFunction(appScript, 'aiCompareDrafts'),
  extractFunction(appScript, 'aiBuildChatPayload'),
  appScript.slice(appScript.indexOf('const liziCloudPending'), appScript.indexOf('function nativeCloudOcrRequest')),
  extractFunction(appScript, 'nativeAiRequest'),
  extractAsyncFunction(appScript, 'aiFetchWithTimeout'),
  extractAsyncFunction(appScript, 'aiCallVisionModel'),
  extractFunction(appScript, 'aiApplyOcrResult'),
  extractFunction(appScript, 'aiCancelOcrResult')
].join('\n'), sandbox);

const NOW = new Date(2026, 11, 30, 12, 0, 0);
const replyObj = {
  is_transaction: true, type: 'expense', amount: '10.00', date: '2026-12-29', time: '23:03',
  merchant: '翟锦涛', note: '向翟锦涛转账', pay: 'wechat', category: '其他', confidence: 96
};
function okResp(content) {
  return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content } }] }) };
}
function errResp(status, objOrText) {
  const text = typeof objOrText === 'string' ? objOrText : JSON.stringify(objOrText);
  return { ok: false, status, text: async () => text };
}

(async function(){
  // 1. 设置清洗：只保存 Base URL / Model；API Key 不应进入 state/meta
  const cfg = sandbox.sanitizeAiVisionConfig({ baseUrl: ' https://api.deepseek.com ', model: ' deepseek-flash ', apiKey: 'sk-should-not-store', extra: 1 });
  assert.strictEqual(cfg.baseUrl, 'https://api.deepseek.com');
  assert.strictEqual(cfg.model, 'deepseek-flash');
  assert.strictEqual('apiKey' in cfg, false, 'AI config in state must not contain apiKey');
  assert.strictEqual(sandbox.sanitizeAiVisionConfig({}).baseUrl, 'https://api.deepseek.com');
  assert.strictEqual(sandbox.sanitizeAiVisionConfig({}).model, 'deepseek-flash');
  assert.strictEqual(sandbox.aiVisionEndpoint('https://api.deepseek.com'), 'https://api.deepseek.com/chat/completions');
  assert.strictEqual(sandbox.aiVisionEndpoint('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1/chat/completions');
  assert.strictEqual(sandbox.aiVisionEndpoint('https://example.com/v1/chat/completions'), 'https://example.com/v1/chat/completions');
  assert.throws(function(){ sandbox.aiVisionEndpoint('http://example.com'); }, /仅支持 https/);
  assert.throws(function(){ sandbox.aiVisionEndpoint('https://api.deepseek.com:8443'); }, /默认端口/);
  assert.throws(function(){ sandbox.aiVisionEndpoint('https://user:pass@api.deepseek.com'); }, /格式不正确/);
  assert.throws(function(){ sandbox.aiVisionEndpoint('https://api.deepseek.com/?x=1'); }, /不能包含账号或参数/);
  assert.strictEqual(sandbox.aiVisionEndpoint('https://api.deepseek.com/v1/chat/completions/'), 'https://api.deepseek.com/v1/chat/completions');

  // 2. JSON 解析专项：裸 JSON、代码块、夹杂文字、content 数组、非法 JSON
  const parsed = sandbox.aiParseJsonContent(JSON.stringify(replyObj));
  assert.strictEqual(parsed.amount, '10.00');
  assert.strictEqual(sandbox.aiParseJsonContent('```json\n' + JSON.stringify(replyObj) + '\n```').merchant, '翟锦涛');
  assert.strictEqual(sandbox.aiParseJsonContent('识别结果如下：' + JSON.stringify(replyObj) + ' 请核对').amount, '10.00');
  assert.strictEqual(sandbox.aiExtractModelContent({ choices: [{ message: { content: [{ type: 'text', text: '{"a":1}' }] } }] }), '{"a":1}');
  assert.strictEqual(sandbox.aiExtractModelContent({ choices: [{ text: 'legacy' }] }), 'legacy');
  assert.throws(function(){ sandbox.aiParseJsonContent(''); }, /返回内容为空/);
  assert.throws(function(){ sandbox.aiParseJsonContent('not json at all'); }, /不是有效 JSON/);
  assert.throws(function(){ sandbox.aiParseJsonContent('[1,2,3]'); }, /不是有效 JSON/);
  assert.strictEqual(sandbox.aiParseVisionResult({ is_transaction: true, amount: '10', time: '12:345' }, '{}', NOW).time, '');
  assert.strictEqual(sandbox.aiParseVisionResult({ is_transaction: true, amount: '10', time: '23:03:15' }, '{}', NOW).time, '23:03');
  assert.throws(function(){ sandbox.aiParseVisionResult({ is_transaction: false }, '{}', NOW); }, /没有可入账的交易/);
  assert.throws(function(){ sandbox.aiParseVisionResult({ is_transaction: true, amount: '' }, '{}', NOW); }, /有效金额/);

  // 3. 字段归一化 + 结果对比（原结果保持不变）
  const p = sandbox.aiParseVisionResult(parsed, 'raw-ai', NOW);
  assert.deepStrictEqual({ type: p.type, amount: p.amount, date: p.date, time: p.time, note: p.note, pay: p.pay, cat: p.cat, conf: p.conf },
    { type: 'expense', amount: 1000, date: '2026-12-29', time: '23:03', note: '翟锦涛', pay: 'wechat', cat: 'other', conf: 96 });
  const fb = sandbox.aiParseVisionResult({ is_transaction: true, type: 'income', amount: '8.5', date: '2027-01-01', time: '25:99', merchant: '退款', pay: '支付宝', category: '工资', confidence: 200 }, 'raw', NOW);
  assert.strictEqual(fb.type, 'income');
  assert.strictEqual(fb.amount, 850);
  assert.strictEqual(fb.date, '2026-12-30');
  assert.strictEqual(fb.time, '');
  assert.strictEqual(fb.pay, 'alipay');
  assert.strictEqual(fb.conf, 90);
  const current = { type: 'expense', amount: '12.00', date: '2026-12-30', time: '10:00', cat: 'food', note: '老王牛肉面', pay: 'alipay', payAcct: '' };
  const candidate = sandbox.aiBuildDraft(p, 'raw-ai');
  const before = JSON.stringify(current);
  const rows = JSON.parse(JSON.stringify(sandbox.aiCompareDrafts(current, candidate)));
  assert.strictEqual(JSON.stringify(current), before, 'compare must not mutate current draft');
  const byKey = {};
  rows.forEach(function(r){ byKey[r.key] = r; });
  assert.strictEqual(byKey.type.same, true);
  assert.strictEqual(byKey.amount.same, false);
  assert.strictEqual(byKey.amount.current, '¥12.00');
  assert.strictEqual(byKey.amount.candidate, '¥10.00');
  assert.strictEqual(byKey.pay.same, false);
  assert.strictEqual(byKey.note.same, false);
  assert.strictEqual(byKey.cat.same, false);
  assert.strictEqual(byKey.datetime.current, '2026-12-30 10:00');
  assert.strictEqual(byKey.datetime.candidate, '2026-12-29 23:03');

  // 4. 确认后才替换：取消保留原结果，确认才换成候选
  sandbox.OCR = { draft: JSON.parse(before), source: 'local', cloudNote: 'old note', lastText: 'old raw', error: '', stage: 'ai-compare', aiPending: { draft: candidate, prevDraft: JSON.parse(before), prevSource: 'local', prevNote: 'old note', prevLastText: 'old raw', prevError: '', prevStage: 'result' }, batch: null };
  sandbox.aiCancelOcrResult();
  assert.strictEqual(sandbox.OCR.draft.amount, '12.00');
  assert.strictEqual(sandbox.OCR.stage, 'result');
  assert.strictEqual(sandbox.OCR.aiPending, null);
  sandbox.OCR = { draft: JSON.parse(before), source: 'local', cloudNote: 'old note', lastText: 'old raw', error: '', stage: 'ai-compare', aiPending: { draft: candidate, prevDraft: JSON.parse(before), prevSource: 'local', prevNote: 'old note', prevLastText: 'old raw', prevError: '', prevStage: 'result' }, batch: null };
  sandbox.aiApplyOcrResult();
  assert.strictEqual(sandbox.OCR.draft.amount, '10.00');
  assert.strictEqual(sandbox.OCR.source, 'ai');
  assert.strictEqual(sandbox.OCR.stage, 'result');
  assert.strictEqual(sandbox.OCR.aiPending, null);

  // 5. API 请求经原生专用通道：JS 只传 url/body/超时，不接触 Key
  let captured = null;
  let approveHost = null;
  let fetchCalled = false;
  sandbox.fetch = async function(){ fetchCalled = true; throw new Error('AI must not use browser fetch'); };
  function mockNative(response, approveResult) {
    sandbox.window.LizhiNative = {
      saveAiApiKey: function(){ return true; },
      hasAiApiKey: function(){ return true; },
      approveAiHost: function(host){ approveHost = host; return approveResult !== false; },
      aiHttpRequestAsync: function(id, url, body, ms){
        captured = { id, url, body, ms };
        sandbox.window.__liziCloudResponse(id);
      },
      takeCloudResponse: function(){
        return typeof response === 'function' ? response() : JSON.stringify(response);
      }
    };
  }
  function nativeOk(content) {
    return { ok: true, status: 200, body: JSON.stringify({ choices: [{ message: { content } }] }) };
  }
  mockNative(nativeOk('```json\n' + JSON.stringify(replyObj) + '\n```'));
  const ok = await sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW, timeoutMs: 200 });
  assert.strictEqual(ok.parsed.amount, 1000);
  assert.strictEqual(ok.parsed.note, '翟锦涛');
  assert.strictEqual(approveHost, 'api.deepseek.com');
  assert.strictEqual(captured.url, 'https://api.deepseek.com/chat/completions');
  assert.strictEqual(captured.ms, 5000, 'native timeout is clamped to at least 5s');
  assert.strictEqual(fetchCalled, false, 'AI request must not fall back to browser fetch');
  assert(!/Authorization|Bearer|sk-/.test(captured.body), 'JS payload must not contain Authorization or any key');
  const sent = JSON.parse(captured.body);
  assert.strictEqual(sent.model, 'deepseek-flash');
  assert.strictEqual(sent.messages[0].content[0].type, 'text');
  assert(sent.messages[0].content[0].text.includes('2026-12-30'), 'prompt should include today date');
  assert.strictEqual(sent.messages[0].content[1].type, 'image_url');
  assert.strictEqual(sent.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,QUJD');
  assert.strictEqual(sent.stream, false);

  // 6. API 异常专项：401/403、404、429、500、200+error、空内容
  const cases = [
    [401, { error: { message: 'invalid api key' } }, /AI 接口鉴权失败（HTTP 401）.*invalid api key/],
    [403, { error: { message: 'forbidden' } }, /AI 接口鉴权失败（HTTP 403）/],
    [404, { error: { message: 'model not found' } }, /AI 接口地址或模型不存在（HTTP 404）/],
    [429, { error: { message: 'rate limit' } }, /请求过于频繁或额度不足（HTTP 429）/],
    [500, { error: { message: 'server boom' } }, /AI 服务暂时不可用（HTTP 500）/],
    [200, { error: { message: 'bad request inside 200' } }, /AI 接口返回错误：bad request inside 200/],
    [200, { choices: [] }, /没有返回识别内容/],
    [200, { choices: [{ message: { content: 'not a json object' } }] }, /AI 返回内容不是有效 JSON/]
  ];
  for (const [status, body, re] of cases) {
    mockNative({ ok: true, status, body: JSON.stringify(body) });
    await assert.rejects(
      sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW, timeoutMs: 200 }),
      re,
      `status ${status} should surface friendly error`
    );
  }
  // HTTP 200 但整包不是 JSON
  mockNative({ ok: true, status: 200, body: '<html>gateway</html>' });
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW, timeoutMs: 200 }),
    /AI 接口返回内容不是有效 JSON/
  );
  // 原生网络错误与超时文案映射
  mockNative({ ok: false, error: '网络请求失败：Unable to resolve host' });
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW, timeoutMs: 200 }),
    /AI 接口网络请求失败/
  );
  mockNative({ ok: false, error: '云端识别超时，请稍后再试' });
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW, timeoutMs: 200 }),
    /AI 识别超时，请稍后重试/
  );

  // 7. 原生错误码透传：未保存 / 解密失败与服务端鉴权失败可区分
  mockNative({ ok: false, error: '还没有保存 AI API Key，请先在「设置 → AI 视觉识别」保存', code: 'ai_key_missing' });
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW }),
    /还没有保存 AI API Key/
  );
  mockNative({ ok: false, error: '已保存的 AI API Key 无法解密（可能因系统安全存储变化），请在「设置 → AI 视觉识别」清除后重新保存', code: 'ai_key_decrypt_failed' });
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW }),
    /无法解密.*清除后重新保存/
  );

  // 8. 审批拒绝不发请求；无原生桥不降级 fetch
  captured = null;
  mockNative(nativeOk('{}'), false);
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW }),
    /未允许访问 AI 接口地址/
  );
  assert.strictEqual(captured, null, 'rejected approval must not send request');
  sandbox.window.LizhiNative = {};
  assert.strictEqual(sandbox.aiVisionSecureAvailable(), false);
  await assert.rejects(
    sandbox.aiCallVisionModel('QUJD', { cfg: { baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash' }, now: NOW }),
    /请在 Android App 中配置 AI 视觉识别/
  );
  assert.strictEqual(fetchCalled, false, 'standalone HTML must not send AI key via fetch');

  console.log('AI OCR checks passed');
})().catch(function(e){
  console.error(e && (e.stack || e.message || e));
  process.exit(1);
});
