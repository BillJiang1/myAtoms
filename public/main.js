/* AI Site Builder demo 前端（原生 JS，无构建步骤） */
(() => {
  const $ = (s) => document.querySelector(s);
  const OWNER_KEY = 'asb_owner_token';

  // ---------- 匿名身份（无需注册） ----------
  const params = new URLSearchParams(location.search);
  let owner = params.get('t') || '';
  try {
    const saved = localStorage.getItem(OWNER_KEY);
    if (!saved && !owner) {
      owner = (crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now()).replace(/-/g, '');
      localStorage.setItem(OWNER_KEY, owner);
    } else if (owner && !saved) {
      localStorage.setItem(OWNER_KEY, owner);
    } else if (saved && !owner) {
      owner = saved;
    } else if (saved && owner && saved !== owner) {
      // URL 里的 token 优先（找回链接场景）
      localStorage.setItem(OWNER_KEY, owner);
    }
  } catch {
    if (!owner) owner = crypto.randomUUID?.() || String(Date.now());
  }

  function ownerLink(extra = {}) {
    const u = new URL(location.href);
    u.searchParams.set('t', owner);
    for (const [k, v] of Object.entries(extra)) {
      if (v == null) u.searchParams.delete(k);
      else u.searchParams.set(k, v);
    }
    return u.toString();
  }

  // ---------- 状态 ----------
  const state = {
    appId: null,
    appTitle: '',
    busy: false,
    messages: [],
    tab: 'run',
  };

  const els = {
    stage: $('#stage'), workspace: $('#workspace'),
    heroForm: $('#hero-form'), heroInput: $('#hero-input'),
    chatForm: $('#chat-form'), chatInput: $('#chat-input'), sendBtn: $('#send-btn'),
    messages: $('#messages'), chatTitle: $('#chat-title'), providerBadge: $('#provider-badge'),
    switcher: $('#app-switcher'), newApp: $('#new-app'), shareBtn: $('#share-btn'),
    frame: $('#preview-frame'), runHint: $('#run-hint'),
    dataHint: $('#data-hint'), dataView: $('#data-view'),
    codeView: $('#code-view code'), reloadBtn: $('#reload-preview'),
    toast: $('#toast'),
    settingsBtn: $('#settings-btn'), settingsModal: $('#settings-modal'),
    cfgKey: $('#cfg-key'), cfgBase: $('#cfg-base'), cfgModel: $('#cfg-model'),
    cfgSave: $('#cfg-save'), cfgStatus: $('#cfg-status'),
  };

  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => els.toast.classList.remove('show'), 2200);
  }

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', 'x-owner-token': owner, ...(opts.headers || {}) };
    const res = await fetch(path, { ...opts, headers });
    if (!res.ok) {
      let msg = `请求失败 (${res.status})`;
      try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    return res;
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  // ---------- 视图模式 ----------
  function showWorkspace() {
    els.stage.hidden = true;
    els.workspace.hidden = false;
    els.switcher.hidden = false;
    els.newApp.hidden = false;
  }
  function showStage() {
    els.workspace.hidden = true;
    els.stage.hidden = false;
    els.switcher.hidden = true;
    els.newApp.hidden = true;
  }

  // ---------- 消息渲染 ----------
  function addMsg(role, text) {
    const wrap = document.createElement('div');
    wrap.className = `msg ${role}`;
    wrap.innerHTML = `<div class="avatar">${role === 'user' ? '我' : 'AI'}</div><div class="bubble"></div>`;
    wrap.querySelector('.bubble').textContent = text;
    els.messages.appendChild(wrap);
    els.messages.scrollTop = els.messages.scrollHeight;
    return wrap.querySelector('.bubble');
  }

  function addThinkingBubble(statusText) {
    const wrap = document.createElement('div');
    wrap.className = 'msg assistant';
    wrap.innerHTML =
      `<div class="avatar">AI</div><div class="bubble">` +
      `<div class="thinking-head"><span class="spinner"></span><span class="status-text">${esc(statusText)}</span></div>` +
      `<ol class="steps"></ol>` +
      `<div class="progress"><div class="progress-bar"></div></div>` +
      `<div class="progress-meta">正在输出代码… <span class="char-count">0</span> 字符</div>` +
      `</div>`;
    els.messages.appendChild(wrap);
    els.messages.scrollTop = els.messages.scrollHeight;
    const bubble = wrap.querySelector('.bubble');
    const stepsEl = bubble.querySelector('.steps');
    const barEl = bubble.querySelector('.progress-bar');
    const metaEl = bubble.querySelector('.progress-meta');
    const charEl = bubble.querySelector('.char-count');
    const statusEl = bubble.querySelector('.status-text');
    let seen = new Set();
    return {
      bubble,
      setStatus(t) { statusEl.textContent = t; },
      addStep(t) {
        if (!t || seen.has(t)) return;
        seen.add(t);
        const li = document.createElement('li');
        li.textContent = t;
        stepsEl.appendChild(li);
        els.messages.scrollTop = els.messages.scrollHeight;
      },
      setStream(raw) {
        // 用「已输出字符数」代替原始 JSON，避免刷屏，同时让用户感知在推进
        charEl.textContent = raw.length.toLocaleString('zh-CN');
        barEl.style.width = Math.min(100, Math.round((raw.length / 12000) * 100)) + '%';
        metaEl.textContent = `正在输出代码… ${raw.length.toLocaleString('zh-CN')} 字符`;
      },
      finish(msg, ok) {
        bubble.classList.add(ok ? 'ok' : 'err');
        bubble.innerHTML = msg;
      },
    };
  }

  // ---------- SSE 生成 ----------
  async function generate(message) {
    if (state.busy) return;
    state.busy = true;
    els.sendBtn.disabled = true;
    showWorkspace();

    addMsg('user', message);
    const thinking = addThinkingBubble(state.appId ? '正在修改应用…' : '正在生成应用…');
    els.chatInput.value = '';

    const controller = new AbortController();
    let finished = false;

    try {
      const res = await fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-owner-token': owner },
        body: JSON.stringify({ message, appId: state.appId || undefined }),
        signal: controller.signal,
      });
      if (!res.ok) {
        let msg = `请求失败 (${res.status})`;
        try { msg = (await res.json()).error || msg; } catch { /* ignore */ }
        throw new Error(msg);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let raw = '';

      const handle = (ev, data) => {
        if (ev === 'status') thinking.setStatus(data.text || '生成中…');
        if (ev === 'thinking') thinking.addStep(data.text);
        if (ev === 'delta') {
          raw += data.text || '';
          thinking.setStream(raw);
        }
        if (ev === 'done') {
          finished = true;
          onGenerated(data.app);
          thinking.finish(
            `<b>${esc(data.app.title)}</b><div class="summary">${esc(data.app.summary || '已生成')}</div>` +
            collectionsHtml(data.app.collections),
            true
          );
        }
        if (ev === 'error') {
          finished = true;
          thinking.finish(esc(data.message || '生成失败'), false);
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let ev = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) ev = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (!data) continue;
          try { handle(ev, JSON.parse(data)); } catch { /* ignore */ }
        }
      }
      if (!finished) thinking.finish('连接中断，请重试', false);
    } catch (err) {
      thinking.finish(esc(`请求失败：${err.message}`), false);
    } finally {
      state.busy = false;
      els.sendBtn.disabled = false;
      els.messages.scrollTop = els.messages.scrollHeight;
    }
  }

  function collectionsHtml(cols) {
    if (!cols?.length) return '';
    return `<div class="cols">` + cols.map((c) =>
      `<span class="col-tag">集合 ${esc(c.name)}${c.fields?.length ? ` · ${esc(c.fields.join(', '))}` : ''}</span>`
    ).join('') + `</div>`;
  }

  // ---------- 生成完成后加载应用 ----------
  async function onGenerated(app) {
    const isNew = state.appId !== app.id;
    state.appId = app.id;
    state.appTitle = app.title;
    els.chatTitle.textContent = app.title;
    if (isNew && state.messages.length === 0) { /* nothing */ }
    history.replaceState(null, '', ownerLink({ app: app.id }));
    await Promise.all([loadPreview(), loadCode(), refreshAppList()]);
    if (state.tab === 'data') loadData();
  }

  async function loadPreview() {
    if (!state.appId) return;
    try {
      const res = await api(`/api/apps/${state.appId}/preview`);
      const html = await res.text();
      els.frame.hidden = false;
      els.runHint.hidden = true;
      els.frame.srcdoc = html;
    } catch (err) {
      toast(`预览加载失败：${err.message}`);
    }
  }

  async function loadCode() {
    if (!state.appId) return;
    try {
      const res = await api(`/api/apps/${state.appId}`);
      const { app } = await res.json();
      els.codeView.textContent = app.html || '';
    } catch { /* ignore */ }
  }

  // ---------- 数据 tab ----------
  async function loadData() {
    if (!state.appId) return;
    els.dataView.innerHTML = '<div class="data-empty">加载中…</div>';
    els.dataHint.hidden = true;
    els.dataView.hidden = false;
    try {
      const res = await api(`/api/apps/${state.appId}/collections`);
      const { collections } = await res.json();
      if (!collections.length) {
        els.dataView.innerHTML = '<div class="data-empty">这个应用还没有声明任何数据集合。</div>';
        return;
      }
      const blocks = await Promise.all(collections.map(async (c) => {
        const r = await api(`/api/apps/${state.appId}/data/${encodeURIComponent(c.name)}`);
        const { docs } = await r.json();
        return renderCollection(c, docs);
      }));
      els.dataView.innerHTML = blocks.join('');
    } catch (err) {
      els.dataView.innerHTML = `<div class="data-empty">加载失败：${esc(err.message)}</div>`;
    }
  }

  function renderCollection(col, docs) {
    const keys = [...new Set([
      ...(col.fields || []),
      ...docs.flatMap((d) => Object.keys(d.data || {})),
    ])];
    const head = `<div class="collection-head">
      <span class="collection-name">${esc(col.name)}</span>
      <span class="collection-fields">${esc((col.fields || []).join(', '))}</span>
      <span class="collection-count">${docs.length} 条</span>
      <button class="btn ghost small" data-clear="${esc(col.name)}" ${docs.length ? '' : 'disabled'}>清空</button>
    </div>`;
    if (!docs.length) return `<div class="collection" data-col="${esc(col.name)}">${head}<div class="data-empty">暂无数据，去「运行」里操作应用试试。</div></div>`;
    const body = `<div class="table-wrap"><table>
      <thead><tr><th>_id</th>${keys.map((k) => `<th>${esc(k)}</th>`).join('')}<th>更新时间</th></tr></thead>
      <tbody>${docs.map((d) => `<tr>
        <td class="mono">${esc(d.id)}</td>
        ${keys.map((k) => `<td>${esc(typeof d.data?.[k] === 'object' ? JSON.stringify(d.data[k]) : d.data?.[k])}</td>`).join('')}
        <td class="mono">${new Date(d.updatedAt).toLocaleString('zh-CN')}</td>
      </tr>`).join('')}</tbody>
    </table></div>`;
    return `<div class="collection" data-col="${esc(col.name)}">${head}${body}</div>`;
  }

  els.dataView.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-clear]');
    if (!btn || !state.appId) return;
    const col = btn.getAttribute('data-clear');
    if (!confirm(`确定清空集合 ${col} 的全部数据吗？`)) return;
    try {
      await api(`/api/apps/${state.appId}/data/${encodeURIComponent(col)}`, { method: 'DELETE' });
      toast(`已清空 ${col}`);
      loadData();
    } catch (err) { toast(`清空失败：${err.message}`); }
  });

  // ---------- 应用列表 ----------
  async function refreshAppList() {
    try {
      const res = await api('/api/apps');
      const { apps } = await res.json();
      if (!apps.length) { els.switcher.hidden = true; return; }
      els.switcher.hidden = false;
      els.switcher.innerHTML = apps.map((a) =>
        `<option value="${esc(a.id)}" ${a.id === state.appId ? 'selected' : ''}>${esc(a.title)}</option>`
      ).join('');
    } catch { /* ignore */ }
  }

  async function openApp(id) {
    try {
      const res = await api(`/api/apps/${id}`);
      const { app } = await res.json();
      state.appId = app.id;
      state.appTitle = app.title;
      els.chatTitle.textContent = app.title;
      els.messages.innerHTML = '';
      for (const m of app.messages || []) {
        addMsg(m.role === 'user' ? 'user' : 'assistant', m.content);
      }
      showWorkspace();
      history.replaceState(null, '', ownerLink({ app: app.id }));
      await Promise.all([loadPreview(), loadCode()]);
      if (state.tab === 'data') loadData();
    } catch (err) {
      toast(`打开失败：${err.message}`);
    }
  }

  function resetToNew() {
    state.appId = null;
    state.appTitle = '';
    state.messages = [];
    els.messages.innerHTML = '';
    els.chatTitle.textContent = '新应用';
    els.frame.hidden = true; els.frame.srcdoc = '';
    els.runHint.hidden = false;
    els.dataView.hidden = true; els.dataHint.hidden = false;
    els.codeView.textContent = '生成应用后可查看源码';
    history.replaceState(null, '', ownerLink({ app: null }));
    showStage();
    els.heroInput.focus();
    refreshAppList();
  }

  // ---------- iframe 桥接（appdb） ----------
  window.addEventListener('message', async (e) => {
    const m = e.data;
    if (!m || m.__appdb !== 'req') return;
    if (e.source !== els.frame.contentWindow) return; // 只信任预览 iframe
    const reply = (payload) => {
      try { els.frame.contentWindow.postMessage({ __appdb: 'res', id: m.id, ...payload }, '*'); } catch { /* ignore */ }
    };
    try {
      if (!state.appId) throw new Error('应用尚未保存');
      const method = m.method;
      const col = String(m.collection || '');
      const args = Array.isArray(m.args) ? m.args : [];
      const base = `/api/apps/${state.appId}/data/${encodeURIComponent(col)}`;

      let result;
      const flat = (d) => (d ? { id: d.id, ...(d.data || {}), createdAt: d.createdAt, updatedAt: d.updatedAt } : null);
      if (method === 'list') {
        const q = args[0] ? `?q=${encodeURIComponent(JSON.stringify(args[0]))}` : '';
        result = ((await (await api(base + q)).json()).docs || []).map(flat);
      } else if (method === 'get') {
        const all = (await (await api(base + `?q=${encodeURIComponent(JSON.stringify({ limit: 500 }))}`)).json()).docs;
        result = flat(all.find((d) => d.id === args[0]) || null);
      } else if (method === 'create') {
        result = flat((await (await api(base, { method: 'POST', body: JSON.stringify({ data: args[0] }) })).json()).doc);
      } else if (method === 'update') {
        result = flat((await (await api(`${base}/${encodeURIComponent(args[0])}`, { method: 'PATCH', body: JSON.stringify({ data: args[1] }) })).json()).doc);
      } else if (method === 'remove') {
        await api(`${base}/${encodeURIComponent(args[0])}`, { method: 'DELETE' });
        result = { ok: true };
      } else {
        throw new Error(`不支持的 appdb 方法：${method}`);
      }
      reply({ result });
      if (['create', 'update', 'remove'].includes(method) && state.tab === 'data') loadData();
    } catch (err) {
      reply({ error: err.message || String(err) });
    }
  });

  // ---------- 事件绑定 ----------
  els.heroForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = els.heroInput.value.trim();
    if (!v) return;
    els.heroInput.value = '';
    generate(v);
  });
  els.chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = els.chatInput.value.trim();
    if (!v || state.busy) return;
    generate(v);
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      els.heroInput.value = chip.dataset.prompt;
      els.heroInput.focus();
      els.heroInput.dispatchEvent(new Event('input'));
    });
  });

  for (const ta of [els.heroInput, els.chatInput]) {
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        ta.closest('form').requestSubmit();
      }
    });
    ta.addEventListener('input', () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
    });
  }

  document.querySelectorAll('.tabs .tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      state.tab = tab.dataset.tab;
      document.querySelectorAll('.tabs .tab').forEach((t) => t.classList.toggle('on', t === tab));
      document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.id === `pane-${tab.dataset.tab}`));
      if (tab.dataset.tab === 'data') loadData();
    });
  });

  els.reloadBtn.addEventListener('click', () => {
    if (state.appId) loadPreview();
  });

  els.newApp.addEventListener('click', resetToNew);

  els.switcher.addEventListener('change', () => {
    if (els.switcher.value) openApp(els.switcher.value);
  });

  els.shareBtn.addEventListener('click', async () => {
    const link = ownerLink(state.appId ? { app: state.appId } : {});
    try {
      await navigator.clipboard.writeText(link);
      toast('找回链接已复制，换设备打开也能看到你的应用');
    } catch {
      prompt('复制下面的链接：', link);
    }
  });

  // ---------- 设置弹窗 ----------
  async function updateProviderBadge() {
    try {
      const h = await (await fetch('/api/health')).json();
      els.providerBadge.textContent = h.provider === 'mock' ? '内置 Mock 生成器' : 'LLM';
    } catch { /* ignore */ }
  }

  function openSettings() {
    els.cfgStatus.textContent = '';
    els.cfgStatus.classList.remove('err');
    els.cfgKey.value = '';
    els.settingsModal.hidden = false;
    fetch('/api/config')
      .then((r) => r.json())
      .then(({ config }) => {
        els.cfgBase.value = config.baseUrl || '';
        els.cfgModel.value = config.model || '';
        els.cfgKey.placeholder = config.hasKey ? `已配置（${config.apiKey}）` : 'sk-...（留空 = 使用 Mock）';
      })
      .catch(() => {});
  }

  function closeSettings() {
    els.settingsModal.hidden = true;
  }

  els.settingsBtn.addEventListener('click', openSettings);
  els.settingsModal.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', closeSettings));

  els.cfgSave.addEventListener('click', async () => {
    els.cfgSave.disabled = true;
    els.cfgStatus.textContent = '保存中…';
    els.cfgStatus.classList.remove('err');
    try {
      const body = { baseUrl: els.cfgBase.value.trim(), model: els.cfgModel.value.trim() };
      // 输入了内容才提交 key；留空表示「保留原 key」
      if (els.cfgKey.value.trim()) body.apiKey = els.cfgKey.value.trim();
      const res = await fetch('/api/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error((await res.json()).error || `保存失败 (${res.status})`);
      const data = await res.json();
      els.cfgStatus.textContent = `已保存，当前生成器：${data.provider === 'mock' ? '内置 Mock' : '真实 LLM'}`;
      els.cfgKey.value = '';
      els.cfgKey.placeholder = data.config.hasKey ? `已配置（${data.config.apiKey}）` : 'sk-...（留空 = 使用 Mock）';
      await updateProviderBadge();
      toast('设置已保存并生效');
    } catch (err) {
      els.cfgStatus.textContent = err.message;
      els.cfgStatus.classList.add('err');
    } finally {
      els.cfgSave.disabled = false;
    }
  });

  // ---------- 启动 ----------
  (async () => {
    await updateProviderBadge();
    await refreshAppList();
    const appParam = params.get('app');
    if (appParam) {
      openApp(appParam);
    } else {
      showStage();
      els.heroInput.focus();
    }
  })();
})();
