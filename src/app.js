import express from 'express';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { isValidCollection } from './db.js';
import { SDK_SOURCE } from './sdk.js';
import { buildMessages, extractJson, normalizeResult, validateResult, isThinkingStep } from './llm.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(__dirname, '..', 'public');

/** 把宿主 SDK 注入到生成应用的 <head> 最前面 */
export function injectSdk(html) {
  if (html.includes('__appdb_sdk__')) return html;
  const tag = `<script>${SDK_SOURCE}</script>`;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + tag);
  return tag + html;
}

function sse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  return {
    send(type, payload = {}) {
      if (res.writableEnded) return;
      res.write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
    },
    end() {
      if (!res.writableEnded) res.end();
    },
  };
}

function applyQuery(docs, query) {
  let out = docs.slice();
  const q = query && typeof query === 'object' ? query : {};
  if (q.where && typeof q.where === 'object') {
    const entries = Object.entries(q.where);
    out = out.filter((d) => entries.every(([k, v]) => d.data?.[k] === v));
  }
  if (typeof q.orderBy === 'string') {
    const dir = q.order === 'asc' ? 1 : -1;
    const key = q.orderBy === 'createdAt' || q.orderBy === 'updatedAt' ? q.orderBy : null;
    out.sort((a, b) => {
      const av = key ? a[key] : a.data?.[q.orderBy];
      const bv = key ? b[key] : b.data?.[q.orderBy];
      if (av === bv) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      return (av > bv ? 1 : -1) * dir;
    });
  }
  const limit = Number(q.limit);
  if (Number.isFinite(limit) && limit > 0) out = out.slice(0, Math.min(limit, 500));
  return out;
}

export function createApp({ repo, provider, config }) {
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.static(PUBLIC_DIR, { index: 'index.html', extensions: ['html'] }));

  const ownerOf = (req) => String(req.get('x-owner-token') || '').trim();

  function requireOwner(req, res) {
    const owner = ownerOf(req);
    if (!owner || owner.length < 8 || owner.length > 128) {
      res.status(400).json({ error: '缺少有效的 x-owner-token' });
      return null;
    }
    return owner;
  }

  function requireApp(req, res) {
    const owner = requireOwner(req, res);
    if (!owner) return null;
    const found = repo.getApp(owner, req.params.appId);
    if (!found) {
      res.status(404).json({ error: '应用不存在' });
      return null;
    }
    return found;
  }

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, provider: provider.name() });
  });

  // ---------- 运行时 LLM 配置 ----------
  app.get('/api/config', (_req, res) => {
    res.json({ config: config.public() });
  });

  app.put('/api/config', (req, res) => {
    const body = req.body || {};
    // apiKey 未传（undefined）表示保留；传空字符串表示清空
    const next = {};
    if ('apiKey' in body) next.apiKey = String(body.apiKey ?? '');
    if ('baseUrl' in body) next.baseUrl = String(body.baseUrl ?? '');
    if ('model' in body) next.model = String(body.model ?? '');
    if ('timeoutMs' in body) next.timeoutMs = Number(body.timeoutMs);
    const pub = config.set(next);
    res.json({ config: pub, provider: provider.name() });
  });

  // ---------- apps ----------
  app.get('/api/apps', (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    res.json({ apps: repo.listApps(owner) });
  });

  app.get('/api/apps/:appId', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    res.json({ app: { ...found, messages: repo.listMessages(found.id) } });
  });

  app.get('/api/apps/:appId/preview', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    res.type('html').send(injectSdk(found.html));
  });

  app.delete('/api/apps/:appId', (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    const ok = repo.deleteApp(owner, req.params.appId);
    if (!ok) return res.status(404).json({ error: '应用不存在' });
    res.json({ ok: true });
  });

  // ---------- generate (SSE) ----------
  app.post('/api/generate', async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;

    const message = String(req.body?.message || '').trim();
    if (!message) return res.status(400).json({ error: 'message 不能为空' });
    if (message.length > 4000) return res.status(400).json({ error: 'message 过长' });

    let existing = null;
    const appId = String(req.body?.appId || '').trim();
    if (appId) {
      existing = repo.getApp(owner, appId);
      if (!existing) return res.status(404).json({ error: '应用不存在' });
    }

    const out = sse(res);
    const ac = new AbortController();
    req.on('close', () => ac.abort());

    let result = null;
    let issues = [];
    try {
      const baseMessages = buildMessages({ message, existing, history: [] });
      for (let attempt = 1; attempt <= 2; attempt++) {
        out.send('status', {
          phase: attempt === 1 ? 'generating' : 'retry',
          text: attempt === 1 ? (existing ? '正在修改应用…' : '正在生成应用…') : '输出不符合规范，正在重试…',
        });

        const messages =
          attempt === 1
            ? baseMessages
            : [
                ...baseMessages,
                {
                  role: 'user',
                  content: `你上一次的输出存在问题：${issues.join('；')}。请严格按要求输出一个 JSON 对象（含 title、summary、collections、html），html 必须是完整文档且数据只通过 window.appdb 访问，禁止外链。`,
                },
              ];

        let raw = '';
        for await (const delta of provider.stream(messages, { signal: ac.signal })) {
          if (isThinkingStep(delta)) {
            out.send('thinking', { text: delta.text });
            continue;
          }
          raw += delta;
          out.send('delta', { text: delta });
        }
        const normalized = normalizeResult(extractJson(raw));
        if (!normalized) {
          issues = ['不是合法 JSON 或缺少 html 字段'];
          continue;
        }
        issues = validateResult(normalized);
        if (issues.length === 0) {
          result = normalized;
          break;
        }
      }

      if (!result) {
        out.send('error', { message: `生成失败：${issues.join('；') || '模型输出不可用'}` });
        return out.end();
      }

      const meta = {
        collections: result.collections,
        provider: provider.name(),
        version: (existing?.meta?.version || 0) + 1,
      };
      const saved = existing
        ? repo.updateApp(owner, existing.id, {
            title: result.title,
            summary: result.summary,
            html: result.html,
            meta,
          })
        : repo.createApp(owner, {
            title: result.title,
            summary: result.summary,
            html: result.html,
            meta,
          });

      repo.addMessage(saved.id, 'user', message);
      repo.addMessage(saved.id, 'assistant', result.summary || result.title);

      out.send('done', {
        app: {
          id: saved.id,
          title: saved.title,
          summary: saved.summary,
          collections: result.collections,
          updatedAt: saved.updatedAt,
        },
      });
    } catch (err) {
      if (!ac.signal.aborted) {
        out.send('error', { message: `生成中断：${err?.message || err}` });
      }
    } finally {
      out.end();
    }
  });

  // ---------- documents ----------
  app.get('/api/apps/:appId/collections', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    const cols = (found.meta?.collections || []).map((c) => ({
      ...c,
      count: repo.listDocs(found.id, c.name).length,
    }));
    res.json({ collections: cols });
  });

  app.get('/api/apps/:appId/data/:collection', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    if (!isValidCollection(req.params.collection)) return res.status(400).json({ error: '非法集合名' });
    let query = {};
    if (req.query.q) {
      try {
        query = JSON.parse(String(req.query.q));
      } catch {
        return res.status(400).json({ error: 'q 必须是 JSON' });
      }
    }
    const docs = applyQuery(repo.listDocs(found.id, req.params.collection), query);
    res.json({ docs });
  });

  app.post('/api/apps/:appId/data/:collection', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    if (!isValidCollection(req.params.collection)) return res.status(400).json({ error: '非法集合名' });
    const data = req.body?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return res.status(400).json({ error: 'data 必须是对象' });
    }
    const doc = repo.createDoc(found.id, req.params.collection, data);
    res.status(201).json({ doc });
  });

  app.patch('/api/apps/:appId/data/:collection/:docId', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    if (!isValidCollection(req.params.collection)) return res.status(400).json({ error: '非法集合名' });
    const patch = req.body?.data ?? req.body;
    const doc = repo.updateDoc(found.id, req.params.collection, req.params.docId, patch);
    if (!doc) return res.status(404).json({ error: '文档不存在' });
    res.json({ doc });
  });

  app.delete('/api/apps/:appId/data/:collection/:docId', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    if (!isValidCollection(req.params.collection)) return res.status(400).json({ error: '非法集合名' });
    const ok = repo.deleteDoc(found.id, req.params.collection, req.params.docId);
    if (!ok) return res.status(404).json({ error: '文档不存在' });
    res.json({ ok: true });
  });

  app.delete('/api/apps/:appId/data/:collection', (req, res) => {
    const found = requireApp(req, res);
    if (!found) return;
    if (!isValidCollection(req.params.collection)) return res.status(400).json({ error: '非法集合名' });
    const removed = repo.clearCollection(found.id, req.params.collection);
    res.json({ ok: true, removed });
  });

  // 兜底：其余路径回到首页
  app.get(/^\/(?!api\/).*/, (_req, res) => {
    res.sendFile(join(PUBLIC_DIR, 'index.html'));
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    console.error('[error]', err?.message || err);
    if (res.headersSent) return;
    res.status(500).json({ error: '服务内部错误' });
  });

  return app;
}
