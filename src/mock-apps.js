// 内置 Mock 应用模板：用于无 LLM_API_KEY 时演示完整链路（生成 → 预览 → 交互 → 持久化）
// 这些模板本身遵守与真实模型相同的输出契约：单文件、无外链、数据只走 window.appdb。

const sharedStyle = `
  :root{
    --bg:#0f1115; --panel:#171a21; --panel-2:#1e222b; --line:#2a2f3a;
    --text:#e8ecf3; --muted:#9aa4b2; --accent:#4f8cff; --danger:#ff5d5d; --ok:#3ecf8e;
  }
  *{box-sizing:border-box}
  body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,"PingFang SC","Microsoft YaHei",sans-serif;
    background:radial-gradient(1200px 600px at 20% -10%,#1b2436 0%,var(--bg) 55%);color:var(--text);min-height:100vh}
  .wrap{max-width:720px;margin:0 auto;padding:28px 18px 64px}
  h1{font-size:22px;margin:0 0 4px}
  .sub{color:var(--muted);font-size:13px;margin-bottom:22px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:14px}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
  input,select,textarea,button{font:inherit;color:inherit}
  input,select,textarea{background:var(--panel-2);border:1px solid var(--line);border-radius:10px;padding:10px 12px;outline:none;min-width:0}
  input:focus,select:focus,textarea:focus{border-color:var(--accent)}
  button{background:var(--accent);border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer}
  button:hover{filter:brightness(1.08)}
  button.ghost{background:transparent;border:1px solid var(--line);color:var(--muted);font-weight:500}
  button.danger{background:transparent;border:1px solid var(--danger);color:var(--danger)}
  .muted{color:var(--muted);font-size:13px}
  .empty{padding:26px;text-align:center;color:var(--muted);border:1px dashed var(--line);border-radius:12px}
  .toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#2a2f3a;border:1px solid var(--line);
    padding:10px 16px;border-radius:10px;font-size:13px;opacity:0;transition:.2s;pointer-events:none}
  .toast.show{opacity:1}
  .spin{display:inline-block;width:14px;height:14px;border:2px solid var(--line);border-top-color:var(--accent);border-radius:50%;
    animation:sp .7s linear infinite;vertical-align:-2px;margin-right:6px}
  @keyframes sp{to{transform:rotate(360deg)}}
`;

const ledgerHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>极简记账本</title>
<style>${sharedStyle}
  .sum{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px}
  .sum div{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px}
  .sum b{display:block;font-size:18px;margin-top:6px}
  .amt.income{color:var(--ok)} .amt.expense{color:var(--danger)}
  ul{list-style:none;margin:0;padding:0}
  li{display:flex;gap:12px;align-items:center;padding:12px 4px;border-bottom:1px solid var(--line)}
  li:last-child{border-bottom:0}
  .tag{font-size:12px;color:var(--muted);background:var(--panel-2);border-radius:999px;padding:3px 9px}
  .grow{flex:1;min-width:0}
  .title{font-weight:600}
  .del{background:transparent;border:0;color:var(--muted);cursor:pointer;font-size:16px}
  .del:hover{color:var(--danger)}
  .amount{font-variant-numeric:tabular-nums;font-weight:700}
</style>
</head>
<body>
<div class="wrap">
  <h1>极简记账本</h1>
  <div class="sub">数据保存在云端数据库，刷新后依然在</div>

  <div class="sum">
    <div><span class="muted">总收入</span><b class="amt income" id="s-in">¥0</b></div>
    <div><span class="muted">总支出</span><b class="amt expense" id="s-out">¥0</b></div>
    <div><span class="muted">结余</span><b id="s-net">¥0</b></div>
  </div>

  <form class="card row" id="form">
    <select id="type" aria-label="类型" style="flex:0 0 88px">
      <option value="expense">支出</option>
      <option value="income">收入</option>
    </select>
    <input id="amount" type="number" step="0.01" min="0.01" placeholder="金额" required style="flex:0 0 110px" />
    <input id="category" placeholder="分类，如餐饮" required style="flex:1 1 110px" />
    <input id="date" type="date" required style="flex:0 0 150px" />
    <button type="submit">添加</button>
  </form>

  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <strong style="font-size:14px">流水</strong>
      <select id="filter" class="ghost" style="padding:6px 10px">
        <option value="all">全部月份</option>
      </select>
    </div>
    <div id="list"><div class="empty">加载中…</div></div>
  </div>
</div>
<div class="toast" id="toast"></div>

<script>
(function(){
  const C = 'transactions';
  const $ = (s) => document.querySelector(s);
  const listEl = $('#list');
  const toastEl = $('#toast');
  let items = [];

  function toast(msg){
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), 2000);
  }
  const money = (n) => '¥' + (Math.round(n * 100) / 100).toLocaleString('zh-CN');
  const monthOf = (d) => String(d || '').slice(0, 7);

  function render(){
    const f = $('#filter').value;
    const shown = f === 'all' ? items : items.filter((it) => monthOf(it.date) === f);
    if (!shown.length){
      listEl.innerHTML = '<div class="empty">还没有记录。在上方添加第一笔收支吧。</div>';
    } else {
      listEl.innerHTML = '<ul>' + shown.slice().reverse().map((it) => {
        const sign = it.type === 'income' ? '+' : '-';
        const cls = it.type === 'income' ? 'income' : 'expense';
        return '<li>' +
          '<div class="grow"><div class="title">' + esc(it.category || '未分类') + '</div>' +
          '<div class="muted">' + esc(it.date || '') + ' · <span class="tag">' + (it.type === 'income' ? '收入' : '支出') + '</span></div></div>' +
          '<div class="amount ' + cls + '">' + sign + money(it.amount) + '</div>' +
          '<button class="del" data-id="' + esc(it.id) + '" title="删除">×</button>' +
        '</li>';
      }).join('') + '</ul>';
    }
    const inc = items.filter((i) => i.type === 'income').reduce((a, b) => a + Number(b.amount || 0), 0);
    const out = items.filter((i) => i.type === 'expense').reduce((a, b) => a + Number(b.amount || 0), 0);
    $('#s-in').textContent = money(inc);
    $('#s-out').textContent = money(out);
    $('#s-net').textContent = money(inc - out);

    const months = [...new Set(items.map((i) => monthOf(i.date)).filter(Boolean))].sort().reverse();
    const cur = $('#filter').value;
    $('#filter').innerHTML = '<option value="all">全部月份</option>' +
      months.map((m) => '<option value="' + m + '">' + m + '</option>').join('');
    $('#filter').value = months.includes(cur) ? cur : 'all';
  }

  function esc(s){
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  async function load(){
    try {
      const docs = await window.appdb.list(C, { orderBy: 'date', order: 'asc' });
      items = docs;
      render();
    } catch (e) {
      listEl.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
    }
  }

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number($('#amount').value);
    if (!amount || amount <= 0) return toast('请输入有效金额');
    const data = {
      type: $('#type').value,
      amount: amount,
      category: $('#category').value.trim(),
      date: $('#date').value
    };
    try {
      const doc = await window.appdb.create(C, data);
      items.push(doc);
      $('#amount').value = '';
      $('#category').value = '';
      render();
      toast('已保存');
    } catch (err) { toast('保存失败：' + err.message); }
  });

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('.del');
    if (!btn) return;
    const id = btn.dataset.id;
    try {
      await window.appdb.remove(C, id);
      items = items.filter((i) => i.id !== id);
      render();
      toast('已删除');
    } catch (err) { toast('删除失败：' + err.message); }
  });

  $('#filter').addEventListener('change', render);

  const today = new Date();
  $('#date').value = today.toISOString().slice(0, 10);
  load();
})();
</script>
</body>
</html>`;

const todoHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>待办清单</title>
<style>${sharedStyle}
  .tabs{display:flex;gap:6px;margin-bottom:12px}
  .tabs button{background:transparent;border:1px solid var(--line);color:var(--muted);padding:6px 12px;font-size:13px;font-weight:500}
  .tabs button.on{background:var(--panel-2);color:var(--text);border-color:var(--accent)}
  ul{list-style:none;margin:0;padding:0}
  li{display:flex;gap:12px;align-items:center;padding:12px 4px;border-bottom:1px solid var(--line)}
  li:last-child{border-bottom:0}
  .cb{width:20px;height:20px;border-radius:6px;border:2px solid var(--line);cursor:pointer;flex:0 0 auto;display:grid;place-items:center}
  .cb.on{background:var(--ok);border-color:var(--ok);color:#0b1a12;font-size:13px}
  .txt{flex:1;min-width:0;word-break:break-word}
  .done .txt{color:var(--muted);text-decoration:line-through}
  .del{background:transparent;border:0;color:var(--muted);cursor:pointer;font-size:16px}
  .del:hover{color:var(--danger)}
  .count{font-size:12px;color:var(--muted)}
</style>
</head>
<body>
<div class="wrap">
  <h1>待办清单</h1>
  <div class="sub">数据保存在云端数据库，刷新后依然在</div>

  <form class="card row" id="form">
    <input id="text" placeholder="要做什么？回车添加" maxlength="120" style="flex:1" required />
    <button type="submit">添加</button>
  </form>

  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:10px">
      <div class="tabs" id="tabs">
        <button data-f="all" class="on">全部</button>
        <button data-f="active">未完成</button>
        <button data-f="done">已完成</button>
      </div>
      <span class="count" id="count"></span>
    </div>
    <div id="list"><div class="empty">加载中…</div></div>
  </div>
</div>
<div class="toast" id="toast"></div>

<script>
(function(){
  const C = 'todos';
  const $ = (s) => document.querySelector(s);
  const listEl = $('#list');
  const toastEl = $('#toast');
  let items = [];
  let filter = 'all';

  function toast(msg){
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => toastEl.classList.remove('show'), 1800);
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function render(){
    const shown = items.filter((i) => filter === 'all' ? true : filter === 'done' ? i.done : !i.done);
    if (!shown.length){
      listEl.innerHTML = '<div class="empty">' + (filter === 'all' ? '还没有待办，添加第一条吧。' : '这里空空如也。') + '</div>';
    } else {
      listEl.innerHTML = '<ul>' + shown.map((it) => (
        '<li class="' + (it.done ? 'done' : '') + '">' +
          '<div class="cb ' + (it.done ? 'on' : '') + '" data-id="' + esc(it.id) + '" data-act="toggle">' + (it.done ? '✓' : '') + '</div>' +
          '<div class="txt">' + esc(it.text) + '</div>' +
          '<button class="del" data-id="' + esc(it.id) + '" data-act="del" title="删除">×</button>' +
        '</li>'
      )).join('') + '</ul>';
    }
    const left = items.filter((i) => !i.done).length;
    $('#count').textContent = items.length ? ('剩 ' + left + ' / 共 ' + items.length) : '';
  }

  async function load(){
    try {
      const docs = await window.appdb.list(C, { orderBy: 'createdAt', order: 'desc' });
      items = docs;
      render();
    } catch (e) {
      listEl.innerHTML = '<div class="empty">加载失败：' + esc(e.message) + '</div>';
    }
  }

  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#text').value.trim();
    if (!text) return;
    try {
      const doc = await window.appdb.create(C, { text: text, done: false });
      items.unshift(doc);
      $('#text').value = '';
      render();
      toast('已添加');
    } catch (err) { toast('添加失败：' + err.message); }
  });

  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-f]');
    if (!b) return;
    filter = b.dataset.f;
    [...$('#tabs').children].forEach((x) => x.classList.toggle('on', x === b));
    render();
  });

  listEl.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const id = el.dataset.id;
    const act = el.dataset.act;
    try {
      if (act === 'del') {
        await window.appdb.remove(C, id);
        items = items.filter((i) => i.id !== id);
        toast('已删除');
      } else {
        const cur = items.find((i) => i.id === id);
        const doc = await window.appdb.update(C, id, { done: !cur.done });
        const idx = items.findIndex((i) => i.id === id);
        items[idx] = doc;
      }
      render();
    } catch (err) { toast('操作失败：' + err.message); }
  });

  load();
})();
</script>
</body>
</html>`;

const pomodoroHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>番茄专注</title>
<style>${sharedStyle}
  .clock{text-align:center;padding:26px 0 10px}
  .time{font-size:64px;font-weight:700;font-variant-numeric:tabular-nums;letter-spacing:2px}
  .phase{color:var(--muted);font-size:13px;letter-spacing:3px;text-transform:uppercase}
  .btns{display:flex;gap:10px;justify-content:center;margin-top:18px}
  ul{list-style:none;margin:0;padding:0}
  li{display:flex;gap:10px;align-items:center;padding:10px 2px;border-bottom:1px solid var(--line);font-size:14px}
  li:last-child{border-bottom:0}
  .grow{flex:1;min-width:0}
  .muted-sm{color:var(--muted);font-size:12px}
</style>
</head>
<body>
<div class="wrap">
  <h1>番茄专注</h1>
  <div class="sub">25 分钟专注 / 5 分钟休息，完成的番茄会记录在云端</div>

  <div class="card">
    <div class="clock">
      <div class="phase" id="phase">聚焦</div>
      <div class="time" id="time">25:00</div>
    </div>
    <div class="btns">
      <button id="toggle">开始</button>
      <button class="ghost" id="reset">重置</button>
    </div>
  </div>

  <div class="card">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <strong style="font-size:14px">完成记录</strong>
      <span class="muted-sm" id="total"></span>
    </div>
    <div id="list"><div class="empty">完成一个番茄后会出现在这里。</div></div>
  </div>
</div>
<div class="toast" id="toast"></div>

<script>
(function(){
  const C = 'sessions';
  const FOCUS = 25 * 60, BREAK = 5 * 60;
  const $ = (s) => document.querySelector(s);
  let left = FOCUS, phase = 'focus', timer = null;
  let rows = [];

  function toast(m){
    const t = $('#toast'); t.textContent = m; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');

  function paint(){
    $('#time').textContent = fmt(left);
    $('#phase').textContent = phase === 'focus' ? '聚焦' : '休息';
    $('#toggle').textContent = timer ? '暂停' : (left === FOCUS || left === BREAK ? '开始' : '继续');
    document.title = fmt(left) + ' · 番茄专注';
  }

  async function finish(){
    clearInterval(timer); timer = null;
    if (phase === 'focus'){
      try {
        const doc = await window.appdb.create(C, { minutes: 25, finishedAt: new Date().toISOString() });
        rows.unshift(doc);
        render();
        toast('完成一个番茄 🍅');
      } catch (e) { toast('记录失败：' + e.message); }
      phase = 'break'; left = BREAK;
    } else {
      toast('休息结束');
      phase = 'focus'; left = FOCUS;
    }
    paint();
  }

  function tick(){
    left--;
    if (left <= 0) return finish();
    paint();
  }

  function render(){
    if (!rows.length){
      $('#list').innerHTML = '<div class="empty">完成一个番茄后会出现在这里。</div>';
      $('#total').textContent = '';
      return;
    }
    $('#list').innerHTML = '<ul>' + rows.slice(0, 12).map((r) => {
      const d = new Date(r.finishedAt);
      return '<li><div class="grow">完成 ' + r.minutes + ' 分钟专注</div><span class="muted-sm">' +
        d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) +
        '</span></li>';
    }).join('') + '</ul>';
    $('#total').textContent = '累计 ' + rows.length * 25 + ' 分钟';
  }

  $('#toggle').addEventListener('click', () => {
    if (timer) { clearInterval(timer); timer = null; }
    else { timer = setInterval(tick, 1000); }
    paint();
  });
  $('#reset').addEventListener('click', () => {
    clearInterval(timer); timer = null;
    left = phase === 'focus' ? FOCUS : BREAK;
    paint();
  });

  (async () => {
    try {
      const docs = await window.appdb.list(C, { orderBy: 'finishedAt', order: 'desc' });
      rows = docs;
    } catch (e) { /* ignore */ }
    render(); paint();
  })();
})();
</script>
</body>
</html>`;

export const MOCK_APPS = {
  ledger: {
    title: '极简记账本',
    summary: '记录每日收支，自动统计收入、支出与结余，可按月份筛选。',
    collections: [
      { name: 'transactions', fields: ['type', 'amount', 'category', 'date'] },
    ],
    html: ledgerHtml,
  },
  todo: {
    title: '待办清单',
    summary: '添加、勾选、删除待办，支持按状态筛选，数据持久化。',
    collections: [{ name: 'todos', fields: ['text', 'done'] }],
    html: todoHtml,
  },
  pomodoro: {
    title: '番茄专注',
    summary: '25 分钟专注计时器，完成的番茄自动记录累计专注时长。',
    collections: [{ name: 'sessions', fields: ['minutes', 'finishedAt'] }],
    html: pomodoroHtml,
  },
};
