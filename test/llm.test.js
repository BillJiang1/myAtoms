import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, normalizeResult, validateResult, createProvider, buildMessages, isThinkingStep } from '../src/llm.js';
import { LLMConfig } from '../src/config.js';

/** 无 Key 的 mock 配置 */
function mockConfig(env = {}) {
  return new LLMConfig('/tmp/asb-llm-test-config.json', env);
}

test('extractJson：直接 JSON / 代码块包裹 / 前后有废话', () => {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
  assert.deepEqual(extractJson('```json\n{"a":2}\n```'), { a: 2 });
  assert.deepEqual(extractJson('好的，如下：{"a":3} 希望有帮助'), { a: 3 });
  assert.deepEqual(extractJson('{"html":"<div>\\n</div>"}'), { html: '<div>\n</div>' });
  assert.equal(extractJson('完全没有 JSON'), null);
  assert.equal(extractJson(''), null);
  assert.equal(extractJson(null), null);
  assert.equal(extractJson('{"broken":'), null);
});

test('extractJson：容忍字符串内裸换行', () => {
  const raw = '{"html":"<div>\n<span>x</span>\n</div>","title":"t"}';
  const obj = extractJson(raw);
  assert.ok(obj);
  assert.equal(obj.title, 't');
  assert.match(obj.html, /<span>x<\/span>/);
});

test('normalizeResult：字段补全与非法输入', () => {
  assert.equal(normalizeResult(null), null);
  assert.equal(normalizeResult({}), null, '缺 html 返回 null');
  assert.equal(normalizeResult({ html: '   ' }), null);

  const r = normalizeResult({
    title: '',
    summary: 123,
    html: '<!DOCTYPE html><html></html>',
    collections: [{ name: 'todos', fields: ['text', 1] }, { nope: true }, 'bad'],
  });
  assert.equal(r.title, '未命名应用');
  assert.equal(r.summary, '');
  assert.deepEqual(r.collections, [{ name: 'todos', fields: ['text'] }]);
});

test('validateResult：识别外链与未使用 appdb', () => {
  const good = normalizeResult({
    title: 't',
    html: '<!DOCTYPE html><html><body><script>window.appdb.list("a")</script></body></html>',
  });
  assert.deepEqual(validateResult(good), []);

  const noAppdb = normalizeResult({ title: 't', html: '<!DOCTYPE html><html><body>hi</body></html>' });
  assert.ok(validateResult(noAppdb).length > 0);

  const cdn = normalizeResult({
    title: 't',
    html: '<!DOCTYPE html><html><head><script src="https://cdn.jsdelivr.net/x.js"></script></head><body><script>window.appdb.list("a")</script></body></html>',
  });
  assert.ok(validateResult(cdn).some((i) => i.includes('外链')));
});

test('buildMessages：新对话与迭代对话的结构', () => {
  const fresh = buildMessages({ message: '做个待办' });
  assert.equal(fresh[0].role, 'system');
  assert.match(fresh[0].content, /window\.appdb/);
  assert.equal(fresh.at(-1).content, '做个待办');

  const iter = buildMessages({
    message: '加搜索',
    existing: { title: 'T', summary: 's', html: '<html></html>', meta: { collections: [{ name: 'todos', fields: [] }] } },
  });
  const last = iter.at(-1).content;
  assert.match(last, /当前已有应用/);
  assert.match(last, /当前 HTML 代码/);
  assert.match(last, /本轮修改需求/);
  assert.match(last, /加搜索/);
});

test('无 API Key 时使用 mock provider，且输出可被解析并通过校验', async () => {
  const provider = createProvider(mockConfig());
  assert.equal(provider.name(), 'mock');

  const messages = buildMessages({ message: '做一个记账本，记录收入和支出' });
  let raw = '';
  for await (const d of provider.stream(messages)) if (!isThinkingStep(d)) raw += d;

  const result = normalizeResult(extractJson(raw));
  assert.ok(result, 'mock 输出应为合法 JSON');
  assert.deepEqual(validateResult(result), [], 'mock 输出应符合契约');
  assert.equal(result.collections[0].name, 'transactions');
  assert.match(result.html, /window\.appdb/);
  assert.doesNotMatch(result.html, /https?:\/\//, '不允许外链');
});

test('mock provider：关键词路由到不同模板', async () => {
  const provider = createProvider(mockConfig());
  const cases = [
    ['做个待办清单', 'todos'],
    ['做一个番茄钟计时器', 'sessions'],
    ['帮我搞个账本', 'transactions'],
  ];
  for (const [msg, col] of cases) {
    let raw = '';
    for await (const d of provider.stream(buildMessages({ message: msg }))) if (!isThinkingStep(d)) raw += d;
    const r = normalizeResult(extractJson(raw));
    assert.equal(r.collections[0].name, col, msg);
  }
});
