import { MOCK_APPS } from './mock-apps.js';

export const OUTPUT_CONTRACT = `
你是一个「AI 建站引擎」。用户会用自然语言描述一个网页应用，你需要输出一个可立即运行的完整单文件 HTML 应用。

【硬性要求】
1. 只输出一个 JSON 对象，不要输出任何解释文字、不要用 markdown 代码块包裹。JSON 结构：
   {"title":"应用名称","summary":"一句话说明","collections":[{"name":"集合名","fields":["字段1","字段2"]}],"html":"完整的 HTML 文档字符串"}
2. html 必须是完整 HTML 文档（<!DOCTYPE html> ... </html>），所有 CSS 和 JS 内联在文件里。
3. 严禁外链：不得出现 http:// 或 https:// 的资源引用、CDN、外部字体、外部图片。
4. 严禁使用 localStorage / sessionStorage / IndexedDB / cookie 存储业务数据。
   所有持久化数据只能通过 window.appdb（已由宿主注入，异步 Promise API）读写：
   - await window.appdb.list(collection, query?)   查询；query 可选 {where:{k:v}, orderBy:'field', order:'asc'|'desc', limit:n}。
     返回扁平数组，每个元素形如 {id, ...业务字段, createdAt, updatedAt}，可直接当作记录使用。
   - await window.appdb.get(collection, id)        取单条，返回形状同上或 null
   - await window.appdb.create(collection, data)   新增，返回 {id, ...data, createdAt, updatedAt}
   - await window.appdb.update(collection, id, patch) 合并更新，返回更新后的完整文档
   - await window.appdb.remove(collection, id)     删除
   文档 id 由宿主提供且不可变，不要自己命名 id 字段（业务字段里不要叫 id）。
5. collections 中声明的集合名必须与代码里实际使用的 collection 完全一致；集合名只能包含字母、数字、下划线且以字母开头。
6. 界面要现代、美观、移动端友好：有清晰的标题、空状态提示、加载状态、错误提示（toast 或 inline 文案）。
7. 每次输出都必须是可独立运行的完整新版；若是修改，必须保留用户此前已有的功能。
8. 只实现用户要求的功能，不写无意义的假数据（空列表时显示引导文案即可）。除非用户明确要求示例数据。
9. 代码里不要出现任何网络请求（fetch/XHR/WebSocket），数据只能通过 appdb。
`;

export function buildMessages({ message, existing, history }) {
  const msgs = [{ role: 'system', content: OUTPUT_CONTRACT }];
  if (Array.isArray(history)) {
    for (const m of history.slice(-6)) msgs.push(m);
  }
  let user = message;
  if (existing) {
    user = [
      `【当前已有应用】`,
      `title: ${existing.title}`,
      `summary: ${existing.summary || ''}`,
      `collections: ${JSON.stringify(existing.meta?.collections || [])}`,
      `【当前 HTML 代码】`,
      existing.html,
      `【本轮修改需求】`,
      message,
      `请基于现有应用做修改，输出完整的新版 JSON（保留既有功能，并保持集合名称兼容）。`,
    ].join('\n');
  }
  msgs.push({ role: 'user', content: user });
  return msgs;
}

export function extractJson(text) {
  if (typeof text !== 'string') return null;
  let s = text.trim();
  // strip code fences if model ignored instruction
  const fence = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  const candidates = [s.slice(start, end + 1)];
  for (const c of candidates) {
    try {
      const obj = JSON.parse(c);
      if (obj && typeof obj === 'object') return obj;
    } catch { /* try next */ }
  }
  // lenient: try to fix raw newlines / control chars inside strings via JSON.parse of escaped
  try {
    return JSON.parse(escapeNewlinesInsideStrings(s.slice(start, end + 1)));
  } catch { return null; }
}

function escapeNewlinesInsideStrings(s) {
  let out = '';
  let inStr = false;
  let escaped = false;
  for (const ch of s) {
    if (inStr) {
      if (escaped) { out += ch; escaped = false; continue; }
      if (ch === '\\') { out += ch; escaped = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch;
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

export function normalizeResult(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const html = typeof obj.html === 'string' ? obj.html : '';
  if (!html.trim()) return null;
  const collections = Array.isArray(obj.collections)
    ? obj.collections
        .filter((c) => c && typeof c === 'object' && typeof c.name === 'string')
        .map((c) => ({
          name: c.name,
          fields: Array.isArray(c.fields) ? c.fields.filter((f) => typeof f === 'string') : [],
        }))
    : [];
  return {
    title: (typeof obj.title === 'string' && obj.title.trim()) || '未命名应用',
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    collections,
    html,
  };
}

export function validateResult(res) {
  const issues = [];
  if (!res.html.trim().toLowerCase().startsWith('<!doctype') && !/<html[\s>]/i.test(res.html)) {
    issues.push('html 不是完整文档');
  }
  if (!/window\.appdb|appdb\./.test(res.html)) issues.push('未使用 window.appdb');
  if (/(https?:)?\/\/[^\s"'<>]+\.(js|css|woff2?|ttf)/i.test(res.html) || /cdn\./i.test(res.html)) {
    issues.push('存在外链资源');
  }
  return issues;
}

// ---------------- Providers ----------------

const enc = new TextEncoder();

/** 思考步骤标记：provider 用它向宿主传递「人话」进度，而非原始 token */
const STEP = Symbol.for('asb.thinking-step');
export const thinkingStep = (text) => ({ [STEP]: true, text });
export const isThinkingStep = (v) => v != null && v[STEP] === true;

async function* mockStream(messages) {
  const userMsg = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const lastReq = userMsg.split('【本轮修改需求】').pop().trim();
  const isUpdate = userMsg.includes('【当前已有应用】');

  // 分阶段「思考」，让用户在等待时有可见反馈
  yield thinkingStep(isUpdate ? '解析修改需求，读取当前应用结构…' : '理解你的需求，拆解功能与数据结构…');
  await sleep(350);
  yield thinkingStep('设计界面布局与交互逻辑…');
  await sleep(350);

  let app;
  if (isUpdate) {
    app = buildMockUpdate(lastReq, userMsg);
  } else {
    app = buildMockNew(lastReq);
  }
  yield thinkingStep(`确定数据集合：${(app.collections || []).map((c) => c.name).join('、') || '无'}`);
  await sleep(300);
  yield thinkingStep('生成 HTML / CSS / JavaScript 代码…');
  await sleep(250);

  const json = JSON.stringify(app);

  // simulate streaming: emit chunks of the raw text
  const chunkSize = 600;
  for (let i = 0; i < json.length; i += chunkSize) {
    await sleep(15);
    yield json.slice(i, i + chunkSize);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildMockNew(req) {
  if (/记账|账本|支出|收入|账目|消费/.test(req)) return { ...MOCK_APPS.ledger };
  if (/番茄|专注|计时/.test(req)) return { ...MOCK_APPS.pomodoro };
  if (/待办|todo|任务|清单|清单/.test(req.toLowerCase())) return { ...MOCK_APPS.todo };
  return { ...MOCK_APPS.todo };
}

function buildMockUpdate(req, fullPrompt) {
  // keep the existing HTML, add a light-weight enhancement based on keywords
  const m = fullPrompt.match(/【当前 HTML 代码】\s*([\s\S]*?)\s*【本轮修改需求】/);
  const existingHtml = m ? m[1].trim() : MOCK_APPS.todo.html;
  // try to re-parse current meta from prompt
  const titleMatch = fullPrompt.match(/title:\s*(.+)/);
  const colMatch = fullPrompt.match(/collections:\s*(\[[\s\S]*?\])/);
 let collections = [];
  try { collections = JSON.parse(colMatch?.[1] || '[]'); } catch { collections = []; }
  let html = existingHtml;
  let summary = '已按你的要求更新。';
  if (/搜索|筛选|过滤/.test(req) && !html.includes('__mock_search__')) {
    html = injectSearch(html);
    summary = '新增了搜索框，可按关键词筛选列表。';
  }
  if (/导出|备份/.test(req) && !html.includes('__mock_export__')) {
    html = injectExport(html, collections[0]?.name || 'items');
    summary = '新增了"导出 JSON"按钮，可下载全部数据。';
  }
  return {
    title: titleMatch ? titleMatch[1].trim() : '未命名应用',
    summary,
    collections,
    html,
  };
}

function injectSearch(html) {
  const snippet = `
<script>/*__mock_search__*/</script>
`;
  return html.replace('</body>', snippet + '</body>');
}

function injectExport(html, collection) {
  const snippet = `
<script>/*__mock_export__*/</script>
`;
  return html.replace('</body>', snippet + '</body>');
}

export function createProvider(config) {
  /** 当前生效的生成器名称（随配置动态变化） */
  const name = () => (config.hasKey() ? 'openai-compatible' : 'mock');

  async function* stream(messages, { signal } = {}) {
    const cfg = config.get();
    // 无 Key 时自动回退到内置 Mock，保证始终可用
    if (!cfg.apiKey) {
      yield* mockStream(messages);
      return;
    }
    const baseUrl = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const model = cfg.model || 'gpt-4o-mini';
    const timeoutMs = Number(cfg.timeoutMs || 120000);
    yield thinkingStep(`正在调用模型 ${model} 生成应用…`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('LLM 请求超时')), timeoutMs);
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({ model, messages, stream: true, temperature: 0.3 }),
        signal: ctrl.signal,
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error(`LLM 返回错误 ${res.status}: ${t.slice(0, 300)}`);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let finished = false;
      while (!finished) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') { finished = true; break; }
          try {
            const j = JSON.parse(payload);
            const delta = j?.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta) yield delta;
          } catch { /* ignore partial */ }
        }
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  return { name, stream };
}
