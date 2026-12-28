import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, createRepo, isValidCollection } from '../src/db.js';

const OWNER = 'owner_aaaaaaaa';
const OTHER = 'owner_bbbbbbbb';

function setup() {
  const db = openDb(':memory:');
  return createRepo(db);
}

test('集合名校验：允许合法名，拒绝非法与保留名', () => {
  assert.equal(isValidCollection('todos'), true);
  assert.equal(isValidCollection('_private1'), true);
  assert.equal(isValidCollection('a'.repeat(40)), true);
  assert.equal(isValidCollection('a'.repeat(41)), false);
  assert.equal(isValidCollection('1abc'), false);
  assert.equal(isValidCollection('has space'), false);
  assert.equal(isValidCollection('drop;table'), false);
  assert.equal(isValidCollection('__proto__'), false);
  assert.equal(isValidCollection(''), false);
  assert.equal(isValidCollection(undefined), false);
});

test('应用创建、读取与归属隔离', () => {
  const repo = setup();
  const app = repo.createApp(OWNER, { title: 'T', html: '<html></html>', meta: { collections: [] } });
  assert.match(app.id, /^app_/);
  assert.equal(app.title, 'T');
  assert.deepEqual(app.meta, { collections: [] });

  assert.ok(repo.getApp(OWNER, app.id));
  assert.equal(repo.getApp(OTHER, app.id), null, '其他归属者不可读取');
  assert.equal(repo.listApps(OTHER).length, 0);
  assert.equal(repo.listApps(OWNER).length, 1);
});

test('应用更新与全量删除（含数据）', () => {
  const repo = setup();
  const app = repo.createApp(OWNER, { title: 'A', html: 'v1', meta: { version: 1 } });
  const upd = repo.updateApp(OWNER, app.id, { title: 'B', html: 'v2', meta: { version: 2 } });
  assert.equal(upd.title, 'B');
  assert.equal(upd.html, 'v2');
  assert.equal(upd.meta.version, 2);

  repo.createDoc(app.id, 'todos', { text: 'x' });
  assert.equal(repo.deleteApp(OWNER, app.id), true);
  assert.equal(repo.getApp(OWNER, app.id), null);
  assert.equal(repo.listDocs(app.id, 'todos').length, 0);
  assert.equal(repo.deleteApp(OWNER, app.id), false, '重复删除返回 false');
});

test('文档 CRUD 与跨应用隔离', () => {
  const repo = setup();
  const a = repo.createApp(OWNER, { title: 'A', html: 'x' });
  const b = repo.createApp(OWNER, { title: 'B', html: 'x' });

  const doc = repo.createDoc(a.id, 'todos', { text: 'hi', done: false });
  assert.equal(doc.data.text, 'hi');
  assert.equal(repo.listDocs(a.id, 'todos').length, 1);
  assert.equal(repo.listDocs(b.id, 'todos').length, 0, '应用间数据隔离');

  const patched = repo.updateDoc(a.id, 'todos', doc.id, { done: true });
  assert.equal(patched.data.done, true);
  assert.equal(patched.data.text, 'hi', 'patch 为合并语义');

  assert.equal(repo.getDoc(a.id, 'todos', 'nope'), null);
  assert.equal(repo.deleteDoc(a.id, 'todos', 'nope'), false);
  assert.equal(repo.deleteDoc(a.id, 'todos', doc.id), true);
  assert.equal(repo.listDocs(a.id, 'todos').length, 0);
});

test('清空集合只影响目标集合', () => {
  const repo = setup();
  const a = repo.createApp(OWNER, { title: 'A', html: 'x' });
  repo.createDoc(a.id, 'todos', { text: '1' });
  repo.createDoc(a.id, 'todos', { text: '2' });
  repo.createDoc(a.id, 'notes', { body: 'keep' });
  assert.equal(repo.clearCollection(a.id, 'todos'), 2);
  assert.equal(repo.listDocs(a.id, 'todos').length, 0);
  assert.equal(repo.listDocs(a.id, 'notes').length, 1);
});

test('消息按顺序存取', () => {
  const repo = setup();
  const a = repo.createApp(OWNER, { title: 'A', html: 'x' });
  repo.addMessage(a.id, 'user', '你好');
  repo.addMessage(a.id, 'assistant', '好的');
  const msgs = repo.listMessages(a.id);
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant']);
  assert.equal(msgs[0].content, '你好');
});
