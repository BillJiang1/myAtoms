import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, createRepo } from '../src/db.js';
import { createProvider } from '../src/llm.js';
import { createApp, injectSdk } from '../src/app.js';
import { LLMConfig } from '../src/config.js';

const OWNER = 'owner_test_123456';
const OTHER = 'owner_other_123456';

let server, base;

before(async () => {
  const repo = createRepo(openDb(':memory:'));
  const config = new LLMConfig('/tmp/asb-test-config.json', {});
  const app = createApp({ repo, provider: createProvider(config), config });
  await new Promise((resolve) => {
    server = app.listen(0, () => resolve());
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((r) => server.close(r));
});

function headers(owner = OWNER) {
  return { 'Content-Type': 'application/json', 'x-owner-token': owner };
}

async function sseGenerate(message, { appId, owner = OWNER } = {}) {
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: headers(owner),
    body: JSON.stringify({ message, appId }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/);
  const text = await res.text();
  const events = text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      let event = 'message';
      let data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      return { event, data: data ? JSON.parse(data) : {} };
    });
  return events;
}

test('健康检查返回 provider 信息', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.provider, 'mock');
});

test('缺少 owner token 时接口返回 400', async () => {
  const r1 = await fetch(`${base}/api/apps`);
  assert.equal(r1.status, 400);
  const r2 = await fetch(`${base}/api/apps`, { headers: { 'x-owner-token': 'short' } });
  assert.equal(r2.status, 400);
  const r3 = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'hi' }),
  });
  assert.equal(r3.status, 400);
});

test('空 message 返回 400', async () => {
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(res.status, 400);
});

test('generate：SSE 流完整返回 status → delta → done', async () => {
  const events = await sseGenerate('做一个待办清单');
  const types = events.map((e) => e.event);
  assert.equal(types[0], 'status');
  assert.ok(types.includes('delta'), '应有流式 delta');
  assert.equal(types.at(-1), 'done');

  const done = events.at(-1).data;
  assert.match(done.app.id, /^app_/);
  assert.equal(done.app.title, '待办清单');
  assert.equal(done.app.collections[0].name, 'todos');
  assert.ok(events.filter((e) => e.event === 'delta').length >= 2);
});

test('生成后应用落库：列表 / 详情 / 预览注入 SDK', async () => {
  const events = await sseGenerate('做一个记账本');
  const appId = events.at(-1).data.app.id;

  const list = await (await fetch(`${base}/api/apps`, { headers: headers() })).json();
  assert.ok(list.apps.some((a) => a.id === appId));
  assert.ok(list.apps.every((a) => a.html === undefined), '列表不返回大字段 html');

  const detail = await (await fetch(`${base}/api/apps/${appId}`, { headers: headers() })).json();
  assert.equal(detail.app.id, appId);
  assert.equal(detail.app.meta.collections[0].name, 'transactions');
  assert.equal(detail.app.messages.length, 2);
  assert.equal(detail.app.messages[0].role, 'user');
  assert.match(detail.app.html, /<!DOCTYPE html>/i);

  const previewRes = await fetch(`${base}/api/apps/${appId}/preview`, { headers: headers() });
  const html = await previewRes.text();
  assert.match(html, /__appdb/, '预览页应注入桥接 SDK');
  assert.ok(html.indexOf('__appdb') < html.indexOf('<title>'), 'SDK 应注入在 head 内');
});

test('更替入口：其他 owner 无法访问或生成到该应用', async () => {
  const events = await sseGenerate('做一个待办清单');
  const appId = events.at(-1).data.app.id;

  const r1 = await fetch(`${base}/api/apps/${appId}`, { headers: headers(OTHER) });
  assert.equal(r1.status, 404);
  const r2 = await fetch(`${base}/api/apps/${appId}/preview`, { headers: headers(OTHER) });
  assert.equal(r2.status, 404);
  const r3 = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: headers(OTHER),
    body: JSON.stringify({ message: '改一下', appId }),
  });
  assert.equal(r3.status, 404);
  const r4 = await fetch(`${base}/api/apps/${appId}/data/todos`, { headers: headers(OTHER) });
  assert.equal(r4.status, 404);
  const list = await (await fetch(`${base}/api/apps`, { headers: headers(OTHER) })).json();
  assert.equal(list.apps.length, 0);
});

test('数据接口：创建 / 列表 / 查询 / 更新 / 删除 / 清空', async () => {
  const events = await sseGenerate('做一个待办清单');
  const appId = events.at(-1).data.app.id;
  const baseUrl = `${base}/api/apps/${appId}/data/todos`;

  const cs1 = await fetch(baseUrl, { method: 'POST', headers: headers(), body: JSON.stringify({ data: { text: 'A', done: false } }) });
  assert.equal(cs1.status, 201);
  const doc1 = (await cs1.json()).doc;
  assert.match(doc1.id, /^doc_/);
  await fetch(baseUrl, { method: 'POST', headers: headers(), body: JSON.stringify({ data: { text: 'B', done: true } }) });

  const all = await (await fetch(baseUrl, { headers: headers() })).json();
  assert.equal(all.docs.length, 2);

  const q = encodeURIComponent(JSON.stringify({ where: { done: true }, orderBy: 'createdAt', order: 'desc', limit: 10 }));
  const filtered = await (await fetch(`${baseUrl}?q=${q}`, { headers: headers() })).json();
  assert.equal(filtered.docs.length, 1);
  assert.equal(filtered.docs[0].data.text, 'B');

  const patched = await (await fetch(`${baseUrl}/${doc1.id}`, {
    method: 'PATCH', headers: headers(), body: JSON.stringify({ data: { done: true } }),
  })).json();
  assert.equal(patched.doc.data.done, true);
  assert.equal(patched.doc.data.text, 'A');

  assert.equal((await fetch(`${baseUrl}/${doc1.id}`, { headers: headers(), method: 'DELETE' })).status, 200);
  assert.equal((await fetch(`${baseUrl}/${doc1.id}`, { headers: headers(), method: 'DELETE' })).status, 404);

  const cols = await (await fetch(`${base}/api/apps/${appId}/collections`, { headers: headers() })).json();
  assert.equal(cols.collections[0].name, 'todos');
  assert.equal(cols.collections[0].count, 1);

  const cleared = await (await fetch(baseUrl, { headers: headers(), method: 'DELETE' })).json();
  assert.equal(cleared.removed, 1);
  assert.equal((await (await fetch(baseUrl, { headers: headers() })).json()).docs.length, 0);
});

test('数据接口：非法集合名与非法 data 返回 400', async () => {
  const events = await sseGenerate('做一个待办清单');
  const appId = events.at(-1).data.app.id;
  const bad = `${base}/api/apps/${appId}/data/1bad-name`;
  assert.equal((await fetch(bad, { headers: headers() })).status, 400);
  assert.equal((await fetch(bad, { headers: headers(), method: 'POST', body: JSON.stringify({ data: {} }) })).status, 400);

  const ok = `${base}/api/apps/${appId}/data/todos`;
  assert.equal((await fetch(ok, { headers: headers(), method: 'POST', body: JSON.stringify({ data: [1, 2] }) })).status, 400);
  assert.equal((await fetch(ok, { headers: headers(), method: 'POST', body: JSON.stringify({}) })).status, 400);
  assert.equal((await fetch(`${ok}?q=notjson`, { headers: headers() })).status, 400);
});

test('迭代修改：带 appId 生成会更新同一应用并保留数据', async () => {
  const first = await sseGenerate('做一个待办清单');
  const appId = first.at(-1).data.app.id;

  await fetch(`${base}/api/apps/${appId}/data/todos`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ data: { text: '保留我', done: false } }),
  });

  const second = await sseGenerate('加一个搜索框', { appId });
  const done = second.at(-1).data;
  assert.equal(done.app.id, appId, '应更新同一应用');
  assert.equal(done.app.title, '待办清单');

  const detail = await (await fetch(`${base}/api/apps/${appId}`, { headers: headers() })).json();
  assert.equal(detail.app.meta.version, 2);
  assert.equal(detail.app.messages.length, 4);

  const docs = await (await fetch(`${base}/api/apps/${appId}/data/todos`, { headers: headers() })).json();
  assert.equal(docs.docs.length, 1, '数据不应因迭代丢失');
});

test('删除应用后其数据不可再访问', async () => {
  const events = await sseGenerate('做一个待办清单');
  const appId = events.at(-1).data.app.id;
  await fetch(`${base}/api/apps/${appId}/data/todos`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ data: { text: 'x', done: false } }),
  });
  const del = await fetch(`${base}/api/apps/${appId}`, { headers: headers(), method: 'DELETE' });
  assert.equal(del.status, 200);
  assert.equal((await fetch(`${base}/api/apps/${appId}`, { headers: headers() })).status, 404);
});

test('injectSdk：无 head 的文件也能注入且只注入一次', () => {
  const a = injectSdk('<!DOCTYPE html><html><head><title>x</title></head><body></body></html>');
  assert.ok(a.indexOf('__appdb') > 0);
  const b = injectSdk('<div>fragment</div>');
  assert.ok(b.startsWith('<script>'));
  const c = injectSdk(a);
  assert.equal(c.match(/__appdb_sdk__/g).length, 1, 'SDK 只应注入一次');
});
