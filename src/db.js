import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';

export const COLLECTION_RE = /^[a-zA-Z_][a-zA-Z0-9_]{0,39}$/;
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

export function isValidCollection(name) {
  return typeof name === 'string' && COLLECTION_RE.test(name) && !RESERVED.has(name);
}

export function newId(prefix = '') {
  return prefix + randomBytes(6).toString('base64url');
}

export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS apps (
      id TEXT PRIMARY KEY,
      owner_token TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT,
      html TEXT NOT NULL,
      meta TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS documents (
      app_id TEXT NOT NULL,
      collection TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (app_id, collection, doc_id)
    );
    CREATE INDEX IF NOT EXISTS idx_docs_app_col ON documents(app_id, collection, created_at);
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      app_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_msg_app ON messages(app_id, id);
  `);
  return db;
}

export function createRepo(db) {
  const now = () => Date.now();

  return {
    // ---------- apps ----------
    createApp(owner, { title, summary = '', html, meta = {} }) {
      const id = newId('app_');
      const t = now();
      db.prepare(
        `INSERT INTO apps (id, owner_token, title, summary, html, meta, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(id, owner, title, summary, html, JSON.stringify(meta), t, t);
      return this.getApp(owner, id);
    },

    getApp(owner, id) {
      const row = db
        .prepare(`SELECT * FROM apps WHERE id = ? AND owner_token = ?`)
        .get(id, owner);
      return row ? rowToApp(row) : null;
    },

    listApps(owner) {
      return db
        .prepare(`SELECT id, title, summary, meta, created_at, updated_at FROM apps WHERE owner_token = ? ORDER BY updated_at DESC`)
        .all(owner)
        .map((r) => ({
          id: r.id,
          title: r.title,
          summary: r.summary,
          meta: safeJson(r.meta, {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
    },

    updateApp(owner, id, { title, summary, html, meta }) {
      const cur = this.getApp(owner, id);
      if (!cur) return null;
      db.prepare(
        `UPDATE apps SET title = ?, summary = ?, html = ?, meta = ?, updated_at = ? WHERE id = ? AND owner_token = ?`
      ).run(
        title ?? cur.title,
        summary ?? cur.summary,
        html ?? cur.html,
        JSON.stringify(meta ?? cur.meta),
        now(),
        id,
        owner
      );
      return this.getApp(owner, id);
    },

    deleteApp(owner, id) {
      const cur = this.getApp(owner, id);
      if (!cur) return false;
      db.prepare(`DELETE FROM apps WHERE id = ? AND owner_token = ?`).run(id, owner);
      db.prepare(`DELETE FROM documents WHERE app_id = ?`).run(id);
      db.prepare(`DELETE FROM messages WHERE app_id = ?`).run(id);
      return true;
    },

    // ---------- messages ----------
    addMessage(appId, role, content) {
      db.prepare(`INSERT INTO messages (app_id, role, content, created_at) VALUES (?, ?, ?, ?)`).run(
        appId, role, content, now()
      );
    },

    listMessages(appId) {
      return db.prepare(`SELECT role, content, created_at FROM messages WHERE app_id = ? ORDER BY id ASC`).all(appId)
        .map((r) => ({ role: r.role, content: r.content, createdAt: r.created_at }));
    },

    // ---------- documents ----------
    listDocs(appId, collection) {
      return db
        .prepare(`SELECT doc_id, data, created_at, updated_at FROM documents WHERE app_id = ? AND collection = ? ORDER BY created_at ASC`)
        .all(appId, collection)
        .map((r) => ({
          id: r.doc_id,
          data: safeJson(r.data, {}),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
        }));
    },

    getDoc(appId, collection, docId) {
      const r = db
        .prepare(`SELECT doc_id, data, created_at, updated_at FROM documents WHERE app_id = ? AND collection = ? AND doc_id = ?`)
        .get(appId, collection, docId);
      return r
        ? { id: r.doc_id, data: safeJson(r.data, {}), createdAt: r.created_at, updatedAt: r.updated_at }
        : null;
    },

    createDoc(appId, collection, data) {
      const docId = newId('doc_');
      const t = now();
      db.prepare(
        `INSERT INTO documents (app_id, collection, doc_id, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(appId, collection, docId, JSON.stringify(data ?? {}), t, t);
      return this.getDoc(appId, collection, docId);
    },

    updateDoc(appId, collection, docId, patch) {
      const cur = this.getDoc(appId, collection, docId);
      if (!cur) return null;
      const data = { ...cur.data, ...(patch && typeof patch === 'object' ? patch : {}) };
      db.prepare(`UPDATE documents SET data = ?, updated_at = ? WHERE app_id = ? AND collection = ? AND doc_id = ?`)
        .run(JSON.stringify(data), now(), appId, collection, docId);
      return this.getDoc(appId, collection, docId);
    },

    deleteDoc(appId, collection, docId) {
      const r = db.prepare(`DELETE FROM documents WHERE app_id = ? AND collection = ? AND doc_id = ?`)
        .run(appId, collection, docId);
      return r.changes > 0;
    },

    clearCollection(appId, collection) {
      const r = db.prepare(`DELETE FROM documents WHERE app_id = ? AND collection = ?`).run(appId, collection);
      return r.changes;
    },
  };
}

function rowToApp(r) {
  return {
    id: r.id,
    title: r.title,
    summary: r.summary,
    html: r.html,
    meta: safeJson(r.meta, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function safeJson(s, fallback) {
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}
