'use strict';
/* G7 — Quản lý thiết bị & điều phối show. Frontend thuần JS, không build step. */

/* ============================== state ============================== */
const S = {
  user: null, perms: {}, modules: [],
  look: { items: [], warehouses: [], users: [], categories: [], shows: [] },
  dict: {}, dash: null, settings: {}, cdTimer: null
};

/* ============================== utils ============================== */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const N = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const nf = new Intl.NumberFormat('vi-VN');
const num = v => nf.format(N(v));
const money = v => nf.format(N(v)) + ' đ';
const h = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dt = s => { if (!s) return '—'; const t = String(s).replace('T', ' '); return t.length > 16 ? t.slice(0, 16) : t; };
const dOnly = s => (!s ? '—' : String(s).slice(0, 10));
const nowLocalInput = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const role = () => (S.user ? S.user.role : '');
const isRole = (...rs) => rs.indexOf(role()) >= 0;
const rw = m => S.perms[m] === 'rw';
const uid = () => (S.user ? S.user.id : 0);

async function api(path, opt) {
  opt = opt || {};
  const headers = Object.assign({}, opt.headers || {});
  let body = opt.body;
  if (body && typeof body !== 'string') body = JSON.stringify(body);
  if (body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await fetch('/api' + path, {
    method: opt.method || (body ? 'POST' : 'GET'),
    body, headers, credentials: 'same-origin', cache: 'no-store'
  });
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.indexOf('json') >= 0) { try { data = await res.json(); } catch (e) { data = null; } }
  else data = await res.text();
  if (res.status === 401) { S.user = null; bootLogin(); throw new Error('Phiên đăng nhập đã hết — đăng nhập lại nhé'); }
  if (!res.ok) throw new Error((data && (data.error || data.message)) || ('Lỗi máy chủ (' + res.status + ')'));
  return data;
}

let toastTimer = null;
function toast(msg, kind) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'toast on' + (kind ? ' ' + kind : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2800);
}
const ok = m => toast(m || 'Đã lưu', 'ok');
const errT = e => toast(e && e.message ? e.message : String(e), 'err');

/* ============================== modal ============================== */
function modal(opts) {
  const root = $('#modal-root');
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = '<div class="modal ' + (opts.wide ? 'wide' : '') + '">' +
    '<div class="modal-h"><h3>' + h(opts.title || '') + '</h3><button class="x" data-x type="button">✕</button></div>' +
    '<div class="modal-b">' + (opts.body || '') + '</div>' +
    (opts.foot ? '<div class="modal-f">' + opts.foot + '</div>' : '') + '</div>';
  root.innerHTML = '';
  root.appendChild(bg);
  const close = () => { root.innerHTML = ''; };
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-x]')) close(); });
  const onKey = e => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
  document.addEventListener('keydown', onKey);
  return { root: bg, close, body: $('.modal-b', bg), foot: $('.modal-f', bg) };
}
function confirmBox(title, htmlBody, yesLabel, onYes, cls) {
  const m = modal({
    title, body: htmlBody,
    foot: '<button class="btn" data-x>Đóng</button><button class="btn ' + (cls || 'pri') + '" id="cf-yes">' + h(yesLabel) + '</button>'
  });
  $('#cf-yes', m.root).onclick = async () => {
    const b = $('#cf-yes', m.root); b.disabled = true;
    try { await onYes(m); m.close(); } catch (e) { errT(e); b.disabled = false; }
  };
  return m;
}

/* ============================== labels ============================== */
const LBL = {
  show: { draft: ['Nháp', 'gray'], confirmed: ['Đã chốt', 'blue'], prepping: ['Đang chuẩn bị', 'amber'], out: ['Đang đi show', 'violet'], returned: ['Đã trả', 'green'], cancelled: ['Đã huỷ', 'red'] },
  dispatch: { draft: ['Nháp', 'gray'], submitted: ['Chờ kho duyệt', 'amber'], wh_approved: ['Kho đã duyệt', 'blue'], tech_approved: ['KT đã duyệt', 'blue'], issued: ['Đã xuất kho', 'green'], rejected: ['Từ chối', 'red'] },
  handover: { pending: ['Chờ xác nhận', 'amber'], confirmed: ['Đã nhận', 'green'], rejected: ['Từ chối', 'red'], returned: ['Đã trả', 'gray'] },
  'return': { submitted: ['Chờ kho xác nhận', 'amber'], confirmed: ['Đã nhập kho', 'green'] },
  repair: { new: ['Mới báo', 'red'], accepted: ['Đã tiếp nhận', 'blue'], waiting_parts: ['Chờ phụ tùng', 'amber'], waiting_funds: ['Chờ kinh phí', 'amber'], done: ['Đã sửa xong', 'blue'], verified: ['Đã kiểm đạt', 'green'], unrepairable: ['Không sửa được', 'gray'] },
  purchase: { requested: ['Đề nghị', 'amber'], processing: ['Kế toán đã xử lý', 'blue'], approved: ['GĐ đã duyệt', 'violet'], paid: ['Đã thanh toán', 'blue'], received: ['Đã nhập kho', 'green'], rejected: ['Từ chối', 'red'] },
  stocktake: { open: ['Đang mở', 'amber'], counting: ['Đang kiểm', 'blue'], reconciled: ['Đã đối chiếu', 'green'] },
  alert: { open: ['Mở', 'red'], resolved: ['Đã xử lý', 'green'] },
  condition: { ok: ['Tốt', 'green'], broken: ['Hỏng', 'red'], missing: ['Thiếu', 'amber'] },
  move: { in: ['Nhập', 'green'], out: ['Xuất', 'violet'], adjust: ['Điều chỉnh', 'amber'], broken: ['Hỏng', 'red'], fix: ['Sửa xong', 'blue'] }
};
function badge(map, key) {
  const m = (LBL[map] || {})[key] || [key || '—', 'gray'];
  return '<span class="badge ' + m[1] + '">' + h(m[0]) + '</span>';
}

/* ============================== lookups ============================== */
function refName(ref, id) {
  const list = S.look[ref] || [];
  const x = list.find(i => String(i.id) === String(id));
  if (!x) return id ? '#' + id : '—';
  if (ref === 'users') return x.full_name || x.username;
  if (ref === 'items') return x.name + (x.abbr ? ' (' + x.abbr + ')' : '');
  return x.name || x.code || ('#' + id);
}
function itemOptions(cur) {
  return S.look.items.filter(i => i.active !== 0).map(i => '<option value="' + i.id + '"' + (String(i.id) === String(cur) ? ' selected' : '') + '>' + h(i.name + (i.abbr ? ' · ' + i.abbr : '') + ' [' + (i.unit || 'cái') + ']') + '</option>').join('');
}
function whOptions(cur) {
  return S.look.warehouses.map(w => '<option value="' + w.id + '"' + (String(w.id) === String(cur) ? ' selected' : '') + '>' + h(w.name) + '</option>').join('');
}
function userOptions(cur) {
  return S.look.users.map(u => '<option value="' + u.id + '"' + (String(u.id) === String(cur) ? ' selected' : '') + '>' + h(u.full_name || u.username) + '</option>').join('');
}
function showOptions(cur) {
  return S.look.shows.map(s => '<option value="' + s.id + '"' + (String(s.id) === String(cur) ? ' selected' : '') + '>' + h(s.code + ' · ' + s.title + ' · ' + dOnly(s.start_at)) + '</option>').join('');
}

/* ============================== shell ============================== */
function pageHead(title, sub, actions) {
  return '<div class="page-head"><div><h1>' + h(title) + '</h1>' + (sub ? '<div class="sub">' + h(sub) + '</div>' : '') + '</div><div class="spacer"></div><div class="btn-row">' + (actions || '') + '</div></div>';
}
function setView(html) { const v = $('#view'); if (v) v.innerHTML = html; }
function tbl(heads, rows, cls) {
  const empty = '<tr><td class="empty" colspan="' + heads.length + '">Chưa có dữ liệu</td></tr>';
  const body = Array.isArray(rows) ? (rows.length ? rows.join('') : empty) : (rows || empty);
  return '<div class="tbl-wrap"><table class="tbl ' + (cls || '') + '"><thead><tr>' + heads.map(x => '<th>' + x + '</th>').join('') + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}
function card(title, bodyHtml, extra) {
  return '<div class="card"><div class="card-h"><h3>' + h(title) + '</h3><div class="spacer"></div>' + (extra || '') + '</div><div class="card-b' + (bodyHtml && bodyHtml.indexOf('<div class="tbl-wrap">') === 0 ? ' flush' : '') + '">' + bodyHtml + '</div></div>';
}
function bindFilter(input, root) {
  if (!input) return;
  input.addEventListener('input', () => {
    const q = input.value.trim().toLowerCase();
    $$('tbody tr', root).forEach(tr => {
      tr.style.display = !q || tr.textContent.toLowerCase().indexOf(q) >= 0 ? '' : 'none';
    });
  });
}

function navGroups() {
  const order = ['Điều hành', 'Vận hành', 'Tài sản', 'Tài chính', 'Hệ thống'];
  const g = {};
  S.modules.forEach(m => {
    if (!S.perms[m.key] || S.perms[m.key] === '-') return;
    (g[m.group] = g[m.group] || []).push(m);
  });
  return order.filter(k => g[k]).map(k => ({ name: k, list: g[k] }));
}
function canView(modKey) {
  return Boolean(S.perms[modKey] && S.perms[modKey] !== '-');
}
function fmtCountdown(sec) {
  if (sec === null || sec === undefined) return 'Vĩnh viễn';
  if (sec <= 0) return 'Đã hết hạn';
  const d = Math.floor(sec / 86400);
  const hh = Math.floor((sec % 86400) / 3600);
  const mm = Math.floor((sec % 3600) / 60);
  const ss = sec % 60;
  const pad = n => String(n).padStart(2, '0');
  return (d > 0 ? d + ' ngày ' : '') + pad(hh) + ':' + pad(mm) + ':' + pad(ss);
}
function openDrawer(on) {
  const sb = $('.sidebar'), bd = $('#nav-bd');
  if (sb) sb.classList.toggle('open', on);
  if (bd) bd.classList.toggle('on', on);
}
function shell() {
  const u = S.user;
  const nav = navGroups().map(grp =>
    '<div class="grp">' + h(grp.name) + '</div>' +
    grp.list.map(m => '<a href="#/' + m.key + '" data-k="' + m.key + '"><span class="ic">' + h(m.icon || '•') + '</span><span>' + h(m.label) + '</span></a>').join('')
  ).join('');
  const hasExp = u.role !== 'director' && u.expires_at;
  const mobTabs = [
    canView('dashboard') ? '<a href="#/dashboard" data-m="dashboard"><span class="mic">🏠</span><span>Tổng quan</span></a>' : '',
    canView('shows') ? '<a href="#/shows" data-m="shows"><span class="mic">🎬</span><span>Show</span></a>' : '',
    '<button type="button" class="qr-fab" id="mob-qr"><span class="mic">📷</span><span>Quét QR</span></button>',
    canView('catalog') ? '<a href="#/catalog" data-m="catalog"><span class="mic">📦</span><span>Thiết bị</span></a>' : '',
    '<button type="button" id="mob-menu"><span class="mic">☰</span><span>Menu</span></button>'
  ].join('');
  $('#app').innerHTML =
    '<div class="nav-backdrop" id="nav-bd"></div>' +
    '<aside class="sidebar"><div class="brand"><div class="logo">G7</div><div><div class="t1">G7 Manager</div><div class="t2" id="brand-sub">Bản chính thức v2</div></div><button type="button" class="drawer-x" id="drawer-x">✕</button></div>' +
    '<nav class="nav" id="nav">' + nav + '</nav><div class="foot" id="foot">v2.0 • ' + h(S.settings.company_short || 'G7') + '</div></aside>' +
    '<div class="main"><div class="topbar">' +
    '<button type="button" class="btn-menu" id="btn-menu" aria-label="Menu">☰</button>' +
    '<div class="crumb" id="crumb">Bảng điều khiển</div><div class="spacer"></div>' +
    (hasExp ? '<span class="exp-pill" id="me-exp" title="Thời hạn tài khoản">⏱ —</span>' : '') +
    '<button class="btn sm" id="btn-scan-qr" title="Quét QR sản phẩm">📷 <span class="btn-text">Quét QR</span></button>' +
    '<button class="btn sm" id="btn-search" title="Tìm nhanh">⌕ <span class="btn-text">Tìm nhanh</span></button>' +
    (canView('alerts') ? '<button class="btn sm" id="btn-alerts">🔔 <span id="alert-n">0</span></button>' : '') +
    '<div class="userbox"><div class="avatar">' + h((u.full_name || u.username || '?').slice(0, 2).toUpperCase()) + '</div>' +
    '<div class="u-text"><div class="nm">' + h(u.full_name || u.username) + '</div><div class="rl">' + h(roleLabel(u.role)) + '</div></div>' +
    '<button class="btn xs ghost" id="btn-logout" title="Đăng xuất">Thoát</button></div></div>' +
    '<div class="view" id="view"></div></div>' +
    '<nav class="mob-bar">' + mobTabs + '</nav>';
  $('#btn-logout').onclick = logout;
  $('#btn-search').onclick = quickSearch;
  $('#btn-scan-qr').onclick = openQRScanner;
  if ($('#btn-alerts')) $('#btn-alerts').onclick = () => { location.hash = '#/alerts'; };
  $('#btn-menu').onclick = () => openDrawer(true);
  $('#mob-menu').onclick = () => openDrawer(true);
  $('#mob-qr').onclick = openQRScanner;
  $('#drawer-x').onclick = () => openDrawer(false);
  $('#nav-bd').onclick = () => openDrawer(false);
  $$('#nav a').forEach(a => a.addEventListener('click', () => openDrawer(false)));
  startCountdownTicker();
  refreshAlertCount();
}
function startCountdownTicker() {
  if (S.cdTimer) clearInterval(S.cdTimer);
  S.cdTimer = setInterval(() => {
    const now = Date.now();
    // Update current user header pill
    const meEl = $('#me-exp');
    if (meEl && S.user && S.user.expires_at) {
      const sec = Math.floor((new Date(S.user.expires_at).getTime() - now) / 1000);
      meEl.textContent = '⏱ ' + fmtCountdown(sec);
      meEl.className = 'exp-pill' + (sec <= 0 ? ' danger' : sec < 86400 * 3 ? ' warn' : '');
      if (sec <= 0) {
        toast('Tài khoản đã hết hạn sử dụng!', 'err');
        logout();
        return;
      }
    }
    // Update all countdown cells on screen
    $$('[data-exp]').forEach(el => {
      const exp = el.dataset.exp;
      if (!exp) return;
      const sec = Math.floor((new Date(exp).getTime() - now) / 1000);
      el.textContent = fmtCountdown(sec);
      el.className = 'cd-badge ' + (sec <= 0 ? 'exp' : sec < 86400 * 3 ? 'warn' : 'ok');
    });
  }, 1000);
}
function roleLabel(r) {
  return ({ director: 'Giám đốc', accountant: 'Kế toán', warehouse: 'Thủ kho', technician: 'Kỹ thuật', staff: 'Nhân viên' })[r] || r;
}
async function refreshAlertCount() {
  try {
    const d = await api('/dashboard');
    S.dash = d;
    const el = $('#alert-n');
    if (el) el.textContent = d.kpi.alerts;
    const f = $('#foot');
    if (f) f.textContent = 'v1.0 • ' + (S.settings.company_name || 'G7') + ' • dữ liệu cục bộ';
  } catch (e) { /* ignore */ }
}
function logout() {
  api('/logout', { method: 'POST' }).catch(() => { }).then(() => { S.user = null; bootLogin(); });
}

/* ============================== login & setup ============================== */
function bootSetup() {
  const v = $('#view'); if (v) v.innerHTML = '';
  $('#app').innerHTML =
    '<div class="login-wrap"><div class="login-art"><div class="big">Khởi tạo hệ thống<br>G7 Manager v2</div>' +
    '<div class="p">Chế độ chạy chính thức — không dùng tài khoản demo. Tạo tài khoản Giám đốc (Admin) đầu tiên để bắt đầu quản lý thiết bị, show, mã QR và phân quyền nhân sự.</div>' +
    '<div class="tags"><span>Chạy chính thức</span><span>Đa thiết bị</span><span>Tự động khóa theo hạn</span><span>Mã QR sản phẩm</span></div></div>' +
    '<div class="login-box"><div class="login-card"><h2>Tạo tài khoản Admin</h2><p class="muted small">Thiết lập tài khoản Giám đốc đầu tiên cho hệ thống.</p>' +
    '<div style="margin-top:12px"><label class="f">Tên công ty</label><input class="inp" id="st-co" placeholder="Công ty TNHH ..."></div>' +
    '<div style="margin-top:10px"><label class="f">Họ và tên</label><input class="inp" id="st-fn" placeholder="Nguyễn Văn A"></div>' +
    '<div style="margin-top:10px"><label class="f">Tên đăng nhập *</label><input class="inp" id="st-u" autocomplete="username" placeholder="admin"></div>' +
    '<div style="margin-top:10px"><label class="f">Mật khẩu * (tối thiểu 6 ký tự)</label><input class="inp" id="st-p" type="password" autocomplete="new-password" placeholder="••••••"></div>' +
    '<div style="margin-top:10px"><label class="f">Số điện thoại</label><input class="inp" id="st-ph" placeholder="09xx xxx xxx"></div>' +
    '<div id="st-err" class="small" style="color:#dc2626;min-height:18px;margin-top:6px"></div>' +
    '<button class="btn pri" id="st-go" style="width:100%;margin-top:6px">Khởi tạo &amp; Đăng nhập</button>' +
    '</div></div></div>';
  $('#st-go').onclick = async () => {
    const body = {
      company_name: $('#st-co').value.trim(),
      full_name: $('#st-fn').value.trim(),
      username: $('#st-u').value.trim(),
      pin: $('#st-p').value,
      phone: $('#st-ph').value.trim()
    };
    if (!body.username || body.pin.length < 6) {
      $('#st-err').textContent = 'Nhập tên đăng nhập và mật khẩu tối thiểu 6 ký tự.';
      return;
    }
    const b = $('#st-go'); b.disabled = true;
    try {
      await api('/setup', { method: 'POST', body });
      ok('Đã khởi tạo tài khoản Admin!');
      await boot();
    } catch (e) { $('#st-err').textContent = e.message; b.disabled = false; }
  };
}

function bootLogin() {
  if (S.cdTimer) { clearInterval(S.cdTimer); S.cdTimer = null; }
  const v = $('#view'); if (v) v.innerHTML = '';
  $('#app').innerHTML =
    '<div class="login-wrap"><div class="login-art"><div class="big">Quản lý thiết bị,<br>điều phối show<br>chính thức.</div>' +
    '<div class="p">Hệ thống quản lý tồn kho, lịch show, phiếu xuất – bàn giao – trả đồ, báo hỏng, mã QR tự động và phân quyền tài khoản đa thiết bị có đếm ngược thời hạn sử dụng.</div>' +
    '<div class="tags"><span>Chính thức v2</span><span>Đa thiết bị</span><span>Quét QR</span><span>Tự khóa theo hạn</span><span>Mobile-ready</span></div></div>' +
    '<div class="login-box"><div class="login-card"><h2>Đăng nhập G7</h2><p class="muted small">Nhập tài khoản được Admin cấp để sử dụng.</p>' +
    '<div style="margin-top:16px"><label class="f">Tên đăng nhập</label><input class="inp" id="lg-u" autocomplete="username" placeholder="Nhập tên đăng nhập"></div>' +
    '<div style="margin-top:12px"><label class="f">Mật khẩu</label><input class="inp" id="lg-p" type="password" autocomplete="current-password" placeholder="Nhập mật khẩu"></div>' +
    '<div id="lg-err" class="small" style="color:#dc2626;min-height:18px;margin-top:8px"></div>' +
    '<button class="btn pri" id="lg-go" style="width:100%;margin-top:4px">Đăng nhập</button>' +
    '<div class="sep"></div><div class="xs muted" style="text-align:center">Tài khoản hết hạn sẽ tự động bị khóa.<br>Liên hệ Giám đốc / Admin nếu cần gia hạn.</div>' +
    '</div></div></div>';
  const goLogin = async () => {
    const username = $('#lg-u').value.trim(), pin = $('#lg-p').value;
    if (!username || !pin) { $('#lg-err').textContent = 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.'; return; }
    const b = $('#lg-go'); b.disabled = true;
    try {
      await api('/login', { method: 'POST', body: { username, pin } });
      await boot();
    } catch (e) { $('#lg-err').textContent = e.message; b.disabled = false; }
  };
  $('#lg-go').onclick = goLogin;
  $('#lg-p').onkeydown = e => { if (e.key === 'Enter') goLogin(); };
  $('#lg-u').onkeydown = e => { if (e.key === 'Enter') $('#lg-p').focus(); };
}

/* ============================== quick search ============================== */
function quickSearch() {
  const m = modal({
    title: 'Tìm nhanh',
    body: '<input class="inp" id="qs" placeholder="Nhập tên thiết bị, viết tắt, mã show, phiếu…" autofocus>' +
      '<div id="qs-out" style="margin-top:12px" class="small muted">Gõ để tìm trong danh mục thiết bị, show và phiếu.</div>',
    foot: '<button class="btn" data-x>Đóng</button>'
  });
  const inp = $('#qs', m.root), out = $('#qs-out', m.root);
  let timer = null;
  const run = async () => {
    const q = inp.value.trim().toLowerCase();
    if (!q) { out.innerHTML = '<span class="muted">Gõ để tìm…</span>'; return; }
    const items = S.look.items.filter(i => (i.name + ' ' + (i.abbr || '') + ' ' + (i.code || '')).toLowerCase().indexOf(q) >= 0).slice(0, 8);
    const rows = items.map(i => '<div class="stat-line"><b>' + h(i.name) + '</b><span class="muted xs">' + h(i.abbr || '') + '</span><span class="spacer" style="flex:1"></span><button class="btn xs" data-item="' + i.id + '">Lịch sử máy</button></div>');
    out.innerHTML = rows.length ? rows.join('') : '<span class="muted">Không thấy thiết bị nào khớp.</span>';
    $$('[data-item]', out).forEach(b => b.onclick = () => { m.close(); location.hash = '#/itemhistory/' + b.dataset.item; });
  };
  inp.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 160); };
  setTimeout(() => inp.focus(), 30);
}

/* ============================== router ============================== */
const PAGES = {};
function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
async function route() {
  if (!S.user) return;
  const raw = (location.hash || '#/dashboard').replace(/^#\/?/, '');
  const seg = raw.split('/');
  const key = seg[0] || 'dashboard';
  const param = seg[1] ? decodeURIComponent(seg[1]) : '';
  $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.k === key));
  $$('.mob-bar a').forEach(a => a.classList.toggle('on', a.dataset.m === key));
  const mod = S.modules.find(m => m.key === key);
  const crumb = $('#crumb');
  if (crumb) crumb.textContent = (mod ? mod.label : 'Bảng điều khiển');
  if (mod) document.title = mod.label + ' · G7';
  const v = $('#view');
  if (!v) return;
  v.innerHTML = '<div class="empty">Đang tải…</div>';
  if (!canView(key)) {
    v.innerHTML = '<div class="card"><div class="card-b" style="text-align:center;padding:34px 16px"><div style="font-size:32px">🔒</div><h3 style="margin-top:8px">Bạn không có quyền truy cập mục này</h3><div class="muted small" style="margin-top:6px">Tài khoản của bạn chỉ xem và thao tác được các chức năng đã được phân quyền.</div><button class="btn pri sm" style="margin-top:14px" onclick="location.hash=\'#/dashboard\'">Về Bảng điều khiển</button></div></div>';
    return;
  }
  try {
    const fn = PAGES[key] || PAGES.dashboard;
    await fn(param);
  } catch (e) {
    v.innerHTML = '<div class="card"><div class="card-b"><b>Không tải được dữ liệu.</b><div class="muted small" style="margin-top:6px">' + h(e.message) + '</div>' +
      '<button class="btn sm" style="margin-top:10px" onclick="location.reload()">Tải lại trang</button></div></div>';
  }
}

/* ============================== dashboard ============================== */
PAGES.dashboard = async function () {
  const d = await api('/dashboard');
  S.dash = d;
  const k = d.kpi;
  const kpi = (lab, val, hint, cls) => '<div class="kpi ' + (cls || '') + '"><div class="stripe"></div><div class="lab">' + h(lab) + '</div><div class="val">' + val + '</div><div class="hint">' + h(hint) + '</div></div>';
  const upRows = (d.upcoming || []).map(s =>
    '<tr class="clk" data-show="' + s.id + '"><td class="mono">' + h(s.code) + '</td><td><b>' + h(s.title) + '</b><div class="xs muted">' + h(s.customer || '') + '</div></td>' +
    '<td>' + h(dt(s.start_at)) + '</td><td class="xs muted">' + h(s.location || '—') + '</td><td>' + h(s.owner_name || '—') + '</td>' +
    '<td class="r">' + N(s.item_count) + '</td><td>' + badge('show', s.status) + '</td></tr>').join('');
  const alRows = (d.alerts || []).map(a =>
    '<div class="stat-line"><span class="badge ' + (a.level === 'danger' ? 'red' : a.level === 'warn' ? 'amber' : 'blue') + '">' + h(a.level === 'danger' ? 'Gấp' : a.level === 'warn' ? 'Cần xử lý' : 'Tin') + '</span>' +
    '<div style="flex:1;min-width:0"><div style="font-weight:600">' + h(a.title) + '</div><div class="xs muted">' + h(dt(a.created_at)) + '</div></div>' +
    '<button class="btn xs" data-alert="' + a.id + '">Xử lý</button></div>').join('');
  const whRows = (d.warehouses || []).map(w => {
    const tot = Math.max(N(w.total), 1);
    return '<div class="stat-line"><div style="width:130px"><b>' + h(w.name) + '</b></div><div class="bar"><i style="width:' + Math.round(N(w.avail) / tot * 100) + '%"></i></div>' +
      '<div class="xs nowrap" style="width:150px;text-align:right">' + num(w.avail) + ' / ' + num(w.total) + ' sẵn sàng</div></div>';
  }).join('');
  const outRows = (d.out_now || []).map(o => '<div class="stat-line"><b style="flex:1">' + h(o.item_name) + '</b><span class="xs muted">' + h(o.warehouse_name) + '</span><span class="badge violet">' + num(o.qty_out) + ' đang ngoài</span></div>').join('');
  const rpRows = (d.repairs || []).map(r => '<div class="stat-line"><b style="flex:1;min-width:0">' + h(r.item_name) + '</b>' + badge('repair', r.status) + '</div>').join('');

  setView(
    pageHead('Bảng điều khiển', new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' }) + ' • việc cần xử lý hôm nay',
      '<button class="btn" id="dash-refresh">⟳ Làm mới</button><button class="btn pri" id="dash-newshow">+ Tạo show</button>') +
    '<div class="grid g-kpi">' +
    kpi('Mã thiết bị', num(k.items), 'đang quản lý', 'k-blue') +
    kpi('Tổng số lượng', num(k.total), 'tất cả kho', 'k-gray') +
    kpi('Khả dụng', num(k.avail), 'sẵn sàng đi show', 'k-green') +
    kpi('Đang đi show', num(k.out), 'đang nằm ngoài kho', 'k-violet') +
    kpi('Hỏng / chờ sửa', num(k.broken), 'chưa dùng được', 'k-red') +
    kpi('Cảnh báo mở', num(k.alerts), 'cần xử lý', 'k-amber') +
    '</div>' +
    '<div class="grid g-2" style="margin-top:14px">' +
    '<div class="card"><div class="card-h"><h3>Show sắp tới</h3><div class="spacer"></div><a class="small" href="#/shows">Tất cả →</a></div><div class="card-b flush">' +
    tbl(['Mã', 'Show', 'Bắt đầu', 'Địa điểm', 'Phụ trách', 'TB', 'Trạng thái'], upRows) + '</div></div>' +
    '<div class="card"><div class="card-h"><h3>Cảnh báo cần xử lý</h3><div class="spacer"></div><a class="small" href="#/alerts">Tất cả →</a></div><div class="card-b">' +
    (alRows || '<div class="muted small">Không có cảnh báo nào. 👍</div>') + '</div></div></div>' +
    '<div class="grid g-3" style="margin-top:14px">' +
    card('Tồn kho theo địa điểm', whRows || '<div class="muted small">Chưa có kho.</div>') +
    card('Đang nằm ngoài kho', outRows || '<div class="muted small">Tất cả thiết bị đang ở kho.</div>') +
    card('Sửa chữa đang mở', rpRows || '<div class="muted small">Không có máy nào đang sửa.</div>') +
    '</div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Việc cần làm</h3></div><div class="card-b"><div class="grid g-3">' +
    '<div><div class="lab xs muted" style="font-weight:700">SHOW ĐANG MỞ</div><div style="font-size:22px;font-weight:800">' + num(k.open_shows) + '</div><a class="small" href="#/shows">Xem lịch show →</a></div>' +
    '<div><div class="lab xs muted" style="font-weight:700">MÁY ĐANG SỬA</div><div style="font-size:22px;font-weight:800">' + num(k.open_repairs) + '</div><a class="small" href="#/repairs">Bảng sửa chữa →</a></div>' +
    '<div><div class="lab xs muted" style="font-weight:700">ĐỀ NGHỊ MUA CHỜ</div><div style="font-size:22px;font-weight:800">' + num(k.pending_purchases) + '</div><a class="small" href="#/purchases">Xem mua sắm →</a></div>' +
    '</div></div></div>'
  );
  $$('#view [data-show]').forEach(tr => tr.onclick = () => go('#/shows/' + tr.dataset.show));
  $$('#view [data-alert]').forEach(b => b.onclick = async () => {
    try { await api('/e/alerts/' + b.dataset.alert, { method: 'PUT', body: { id: N(b.dataset.alert), status: 'resolved' } }); ok('Đã đánh dấu xử lý'); route(); } catch (e) { errT(e); }
  });
  $('#dash-refresh').onclick = () => route();
  $('#dash-newshow').onclick = () => showForm();
};

/* ============================== entity engine ============================== */
function entOf(name) { return S.dict[name]; }
function optLabel(f, v) {
  const o = (f.options || []).find(x => String(x.v) === String(v));
  return o ? o.l : v;
}
function entCell(ent, fname, row) {
  const f = (ent.fields || []).find(x => x.name === fname) || { name: fname };
  const v = row[fname];
  if (f.type === 'ref') return h(refName(f.ref, v));
  if (f.type === 'bool') return N(v) ? '<span class="badge green">Có</span>' : '<span class="badge gray">Không</span>';
  if (f.type === 'select') return h(optLabel(f, v) || '—');
  if (f.name === 'created_at' || f.name === 'started_at' || f.name === 'done_at') return h(dt(v));
  if (f.type === 'money') return '<span class="nowrap">' + money(v) + '</span>';
  if (v === null || v === undefined || v === '') return '<span class="muted">—</span>';
  const s = String(v);
  return h(s.length > 120 ? s.slice(0, 120) + '…' : s);
}
async function entityBlock(entName, mount, opts) {
  opts = opts || {};
  const ent = entOf(entName);
  if (!ent) { mount.innerHTML = '<div class="empty">Thiếu định nghĩa bảng ' + h(entName) + '</div>'; return; }
  const q = opts.q || '';
  const page = opts.page || 1;
  let data = { rows: [], total: 0, pages: 1 };
  try { data = await api('/e/' + entName + '?q=' + encodeURIComponent(q) + '&page=' + page + '&size=' + (opts.size || 50)); } catch (e) { mount.innerHTML = '<div class="card"><div class="card-b">' + h(e.message) + '</div></div>'; return; }
  const canW = rw(ent.module) && !ent.noWrite;
  const rows = (data.rows || []).map(r => {
    const tds = (ent.list || []).map(f => '<td' + ((f === 'min_stock' || N(r[f]) && (f === 'qty' || f === 'cost' || f === 'est_cost' || f === 'actual_cost')) ? ' class="r"' : '') + '>' + entCell(ent, f, r) + '</td>').join('');
    const qrTd = entName === 'items' ? '<td class="c"><button type="button" class="btn xs" data-qr-id="' + r.id + '" title="Xem & in mã QR">QR</button></td>' : '';
    return '<tr' + (canW ? ' class="clk" data-id="' + r.id + '"' : '') + '>' + tds + qrTd + '</tr>';
  });
  const heads = (ent.list || []).map(f => { const fd = (ent.fields || []).find(x => x.name === f); return h(fd ? fd.label : f); }).concat(entName === 'items' ? ['Mã QR'] : []);
  mount.innerHTML = '<div class="card"><div class="card-h"><h3>' + h(opts.title || ent.label) + '</h3>' +
    '<span class="muted xs">' + num(data.total) + ' dòng</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="eb-q" placeholder="Tìm…" value="' + h(q) + '"></div>' +
    (canW ? '<button class="btn pri" id="eb-add">+ Thêm</button>' : '') + '</div>' +
    '<div class="card-b flush">' + tbl(heads, rows) + '</div>' +
    (data.pages > 1 ? '<div class="card-b" style="display:flex;gap:8px;align-items:center"><button class="btn sm" id="eb-prev"' + (page <= 1 ? ' disabled' : '') + '>← Trước</button><span class="small muted">Trang ' + page + ' / ' + data.pages + '</span><button class="btn sm" id="eb-next"' + (page >= data.pages ? ' disabled' : '') + '>Sau →</button></div>' : '') +
    '</div>';
  const qi = $('#eb-q', mount);
  if (qi) qi.onkeydown = e => { if (e.key === 'Enter') entityBlock(entName, mount, Object.assign({}, opts, { q: qi.value.trim(), page: 1 })); };
  $$('[data-qr-id]', mount).forEach(btn => btn.onclick = e => {
    e.stopPropagation();
    const row = (data.rows || []).find(r => String(r.id) === btn.dataset.qrId);
    if (row) showItemQR(row);
  });
  if (canW) {
    $('#eb-add', mount).onclick = () => entityForm(entName, null, () => entityBlock(entName, mount, opts));
    $$('tbody tr[data-id]', mount).forEach(tr => tr.onclick = async () => {
      const row = (data.rows || []).find(r => String(r.id) === tr.dataset.id);
      entityForm(entName, row, () => entityBlock(entName, mount, opts));
    });
  }
  const prev = $('#eb-prev', mount), next = $('#eb-next', mount);
  if (prev) prev.onclick = () => entityBlock(entName, mount, Object.assign({}, opts, { page: page - 1 }));
  if (next) next.onclick = () => entityBlock(entName, mount, Object.assign({}, opts, { page: page + 1 }));
}
function entityForm(entName, row, done) {
  const ent = entOf(entName);
  if (!ent) return;
  const isNew = !row;
  const fields = (ent.fields || []).map(f => {
    const v = row ? (row[f.name] === null || row[f.name] === undefined ? '' : row[f.name]) : (f.type === 'bool' ? 1 : (f.type === 'select' ? (f.options && f.options[0] ? f.options[0].v : '') : ''));
    let input = '';
    if (f.type === 'textarea') input = '<textarea class="inp" name="' + f.name + '">' + h(v) + '</textarea>';
    else if (f.type === 'select') input = '<select class="inp" name="' + f.name + '">' + (f.options || []).map(o => '<option value="' + h(o.v) + '"' + (String(o.v) === String(v) ? ' selected' : '') + '>' + h(o.l) + '</option>').join('') + '</select>';
    else if (f.type === 'ref') {
      const list = S.look[f.ref] || [];
      input = '<select class="inp" name="' + f.name + '"><option value="">— chọn —</option>' + list.map(o => '<option value="' + o.id + '"' + (String(o.id) === String(v) ? ' selected' : '') + '>' + h(refName(f.ref, o.id)) + '</option>').join('') + '</select>';
    } else if (f.type === 'bool') input = '<label class="small" style="display:flex;gap:7px;align-items:center;padding-top:6px"><input type="checkbox" name="' + f.name + '"' + (N(v) ? ' checked' : '') + '> Có</label>';
    else if (f.type === 'password') input = '<input class="inp" type="password" name="' + f.name + '" placeholder="' + (isNew ? 'Đặt mật khẩu' : 'Để trống nếu không đổi') + '" autocomplete="new-password">';
    else if (f.type === 'num' || f.type === 'money') input = '<input class="inp" type="number" name="' + f.name + '" value="' + h(v) + '">';
    else input = '<input class="inp" name="' + f.name + '" value="' + h(v) + '"' + (f.name === 'code' || f.name === 'pin' ? '' : '') + '>';
    return '<div class="' + (f.type === 'textarea' ? 'full' : '') + '"><label class="f">' + h(f.label) + (f.req ? ' *' : '') + '</label>' + input + '</div>';
  }).join('');
  const m = modal({
    title: (isNew ? 'Thêm mới · ' : 'Sửa · ') + ent.label,
    wide: true,
    body: '<div class="form-grid">' + fields + '</div>' + (ent.noDel ? '' : '') ,
    foot: (row && !ent.noDel && rw(ent.module) ? '<button class="btn dan" id="ef-del">Xoá</button><div class="spacer" style="flex:1"></div>' : '') +
      '<button class="btn" data-x>Đóng</button><button class="btn pri" id="ef-save">Lưu</button>'
  });
  const collect = () => {
    const out = {};
    (ent.fields || []).forEach(f => {
      const el = m.body.querySelector('[name="' + f.name + '"]');
      if (!el) return;
      if (f.type === 'bool') out[f.name] = el.checked ? 1 : 0;
      else out[f.name] = el.value;
    });
    if (row) out.id = row.id;
    return out;
  };
  $('#ef-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try { const saved = await api('/e/' + entName, { method: row ? 'PUT' : 'POST', body: collect() }); m.close(); ok('Đã lưu'); const look = await api('/lookups').catch(() => null); if (look) { S.look = Object.assign(S.look, look); if (look.settings) S.settings = look.settings; } if (done) done(); if (entName === 'items' && isNew && saved) showItemQR(saved); } catch (err) { errT(err); b.disabled = false; }
  };
  const del = $('#ef-del', m.root);
  if (del) del.onclick = () => confirmBox('Xoá bản ghi?', '<div class="small">Bản ghi sẽ bị xoá khỏi <b>' + h(ent.label) + '</b>. Thao tác này không hoàn tác được.</div>', 'Xoá', async () => {
    await api('/e/' + entName + '/' + row.id, { method: 'DELETE' }); m.close(); ok('Đã xoá'); if (done) done();
  }, 'dan');
}

/* ============================== catalog ============================== */
PAGES.catalog = async function (param) {
  const tab = param || 'items';
  setView(pageHead('Danh mục thiết bị – vật tư', 'Danh mục gốc dùng cho toàn bộ hệ thống') +
    '<div class="tabs" id="cat-tabs"><button data-t="items" class="' + (tab === 'items' ? 'on' : '') + '">Thiết bị / vật tư</button>' +
    '<button data-t="categories" class="' + (tab === 'categories' ? 'on' : '') + '">Nhóm thiết bị</button>' +
    '<button data-t="abbrs" class="' + (tab === 'abbrs' ? 'on' : '') + '">Từ điển viết tắt</button></div><div id="cat-box"></div>');
  $$('#cat-tabs button').forEach(b => b.onclick = () => { location.hash = '#/catalog/' + b.dataset.t; });
  const box = $('#cat-box');
  await entityBlock(tab, box, {});
  if (tab === 'items') {
    const add = document.createElement('div');
    add.className = 'card';
    add.style.marginTop = '14px';
    add.innerHTML = '<div class="card-h"><h3>Nhập / xuất danh mục</h3></div><div class="card-b small muted">' +
      'Thêm thiết bị trực tiếp bằng nút <b>+ Thêm</b> ở trên. Khi cần nhập hàng loạt, dùng <a href="#/integrations">Tích hợp & mở rộng</a> để tải CSV mẫu và dán dữ liệu.</div>';
    box.after(add);
  }
};

/* ============================== warehouses + stock matrix ============================== */
PAGES.warehouses = async function (param) {
  const tab = param || 'list';
  setView(pageHead('Kho & địa điểm', 'Tồn kho theo từng kho, người phụ trách, ma trận thiết bị × kho') +
    '<div class="tabs" id="wh-tabs"><button data-t="list" class="' + (tab === 'list' ? 'on' : '') + '">Danh sách kho</button>' +
    '<button data-t="matrix" class="' + (tab === 'matrix' ? 'on' : '') + '">Ma trận tồn kho</button></div><div id="wh-box"></div>');
  $$('#wh-tabs button').forEach(b => b.onclick = () => { location.hash = '#/warehouses/' + b.dataset.t; });
  const box = $('#wh-box');
  if (tab === 'list') { await entityBlock('warehouses', box, {}); return; }
  const rows = await api('/stock');
  const whs = S.look.warehouses;
  const byItem = {};
  rows.forEach(r => {
    const k = r.item_id;
    byItem[k] = byItem[k] || { name: r.item_name, abbr: r.abbr, unit: r.unit, cells: {}, total: 0 };
    byItem[k].cells[r.warehouse_id] = r;
    byItem[k].total += N(r.qty_total);
  });
  const heads = ['Thiết bị'].concat(whs.map(w => h(w.name))).concat(['Tổng']);
  const trows = Object.keys(byItem).map(k => {
    const it = byItem[k];
    const tds = whs.map(w => {
      const c = it.cells[w.id];
      if (!c) return '<td class="c muted">—</td>';
      const av = N(c.qty_avail), tot = N(c.qty_total), outQ = N(c.qty_out), br = N(c.qty_broken);
      return '<td class="c"><b>' + num(av) + '</b> <span class="xs muted">/ ' + num(tot) + '</span>' +
        (outQ ? ' <span class="badge violet">' + num(outQ) + ' ngoài</span>' : '') + (br ? ' <span class="badge red">' + num(br) + ' hỏng</span>' : '') + '</td>';
    }).join('');
    return '<tr><td><b>' + h(it.name) + '</b> <span class="xs muted">' + h(it.abbr || '') + '</span></td>' + tds + '<td class="r"><b>' + num(it.total) + '</b></td></tr>';
  });
  box.innerHTML = '<div class="card"><div class="card-h"><h3>Tồn kho: khả dụng / tổng</h3><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="mx-q" placeholder="Lọc thiết bị…"></div></div><div class="card-b flush">' +
    tbl(heads, trows) + '</div></div>';
  bindFilter($('#mx-q'), box);
};

/* ============================== shows ============================== */
PAGES.shows = async function (param) {
  if (param) return showDetail(param);
  const rows = await api('/shows');
  const trows = rows.map(s => '<tr class="clk" data-show="' + s.id + '"><td class="mono">' + h(s.code) + '</td>' +
    '<td><b>' + h(s.title) + '</b><div class="xs muted">' + h(s.customer || '') + '</div></td>' +
    '<td>' + h(dt(s.start_at)) + '<div class="xs muted">→ ' + h(dt(s.end_at)) + '</div></td>' +
    '<td>' + h(s.location || '—') + '</td><td>' + h(s.owner_name || '—') + '</td>' +
    '<td class="r">' + num(s.qty_count) + '</td><td>' + badge('show', s.status) + '</td></tr>');
  setView(pageHead('Lịch show & đặt chỗ', 'Giữ chỗ thiết bị theo thời gian, tránh trùng lịch',
    (rw('shows') ? '<button class="btn pri" id="sh-new">+ Tạo show</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Danh sách show</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="sh-q" placeholder="Tìm show, khách, địa điểm…"></div></div>' +
    '<div class="card-b flush">' + tbl(['Mã', 'Show / khách', 'Thời gian', 'Địa điểm', 'Phụ trách', 'SL thiết bị', 'Trạng thái'], trows) + '</div></div>');
  bindFilter($('#sh-q'), $('#view'));
  $$('#view [data-show]').forEach(tr => tr.onclick = () => go('#/shows/' + tr.dataset.show));
  const nb = $('#sh-new'); if (nb) nb.onclick = () => showForm(null, rows.length ? null : null);
};
function showForm(row, preset, after) {
  preset = preset || {};
  const v = row || preset;
  const m = modal({
    title: row ? 'Sửa show · ' + row.code : 'Tạo show mới',
    wide: true,
    body: '<div class="form-grid">' +
      '<div class="full"><label class="f">Tên show *</label><input class="inp" id="sf-title" value="' + h(v.title || '') + '" placeholder="VD: Gala khai trương ABC"></div>' +
      '<div><label class="f">Khách hàng</label><input class="inp" id="sf-cust" value="' + h(v.customer || '') + '"></div>' +
      '<div><label class="f">Địa điểm</label><input class="inp" id="sf-loc" value="' + h(v.location || '') + '"></div>' +
      '<div><label class="f">Liên hệ</label><input class="inp" id="sf-contact" value="' + h(v.contact || '') + '"></div>' +
      '<div><label class="f">Người phụ trách</label><select class="inp" id="sf-owner"><option value="">— chọn —</option>' + userOptions(v.owner_id) + '</select></div>' +
      '<div><label class="f">Bắt đầu *</label><input class="inp" type="datetime-local" id="sf-start" value="' + h(v.start_at ? String(v.start_at).slice(0, 16) : nowLocalInput()) + '"></div>' +
      '<div><label class="f">Kết thúc</label><input class="inp" type="datetime-local" id="sf-end" value="' + h(v.end_at ? String(v.end_at).slice(0, 16) : '') + '"></div>' +
      '<div><label class="f">Trạng thái</label><select class="inp" id="sf-status">' + ['draft', 'confirmed', 'prepping', 'out', 'returned', 'cancelled'].map(k => '<option value="' + k + '"' + (String(v.status || 'draft') === k ? ' selected' : '') + '>' + LBL.show[k][0] + '</option>').join('') + '</select></div>' +
      '<div class="full"><label class="f">Ghi chú</label><textarea class="inp" id="sf-note">' + h(v.note || '') + '</textarea></div>' +
      '</div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="sf-save">Lưu show</button>'
  });
  $('#sf-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const body = {
      title: $('#sf-title', m.root).value.trim(), customer: $('#sf-cust', m.root).value.trim(),
      location: $('#sf-loc', m.root).value.trim(), contact: $('#sf-contact', m.root).value.trim(),
      owner_id: N($('#sf-owner', m.root).value), start_at: $('#sf-start', m.root).value.replace('T', ' '),
      end_at: $('#sf-end', m.root).value.replace('T', ' '), status: $('#sf-status', m.root).value,
      note: $('#sf-note', m.root).value
    };
    if (!body.title) { toast('Nhập tên show', 'err'); b.disabled = false; return; }
    try {
      const r = await api('/shows', { method: 'POST', body: Object.assign({ id: row ? row.id : 0 }, body) });
      m.close(); ok(row ? 'Đã cập nhật show' : 'Đã tạo show ' + (r.code || ''));
      if (after) after(r); else if (r.id) go('#/shows/' + r.id); else route();
    } catch (err) { errT(err); b.disabled = false; }
  };
}
async function showDetail(id) {
  const d = await api('/shows/' + id);
  const s = d.show, items = d.items || [], av = d.availability || [], disps = d.dispatches || [];
  const avRows = av.map((a, idx) => {
    const st = a.state === 'ok' ? '<span class="badge green">Đủ</span>' : (a.state === 'trùng lịch' ? '<span class="badge amber">Trùng lịch</span>' : '<span class="badge red">Hết máy</span>');
    return '<tr><td class="c">' + (idx + 1) + '</td><td><b>' + h(a.item_name) + '</b> <span class="xs muted">' + h(a.abbr || '') + '</span></td>' +
      '<td class="r"><b>' + num(a.need) + '</b></td><td class="r">' + num(a.total) + '</td><td class="r">' + num(a.available) + '</td>' +
      '<td class="r">' + (N(a.shortage) ? '<b style="color:#dc2626">' + num(a.shortage) + '</b>' : '0') + '</td><td>' + st + '</td>' +
      '<td class="r">' + (rw('shows') ? '<button class="btn xs" data-delitem="' + a.show_item_id + '">Bỏ</button>' : '') + '</td></tr>';
  });
  const totalShort = av.reduce((x, a) => x + N(a.shortage), 0);
  const dispRows = disps.map(x => '<tr class="clk" data-disp="' + x.id + '"><td class="mono">' + h(x.code) + '</td><td>' + h(dt(x.created_at)) + '</td><td>' + badge('dispatch', x.status) + '</td><td class="r">→</td></tr>');
  setView(pageHead(s.code + ' · ' + s.title, [s.customer, s.location, dt(s.start_at) + ' → ' + dt(s.end_at)].filter(Boolean).join(' • '),
    '<button class="btn" onclick="history.back()">← Quay lại</button>' +
    (rw('shows') ? '<button class="btn" id="sd-edit">Sửa</button><button class="btn" id="sd-copy">Sao chép</button>' : '') +
    (rw('dispatches') ? '<button class="btn pri" id="sd-dispatch">Lập phiếu xuất</button>' : '') +
    '<button class="btn" onclick="window.print()">In</button>') +
    '<div class="grid g-2">' +
    '<div class="card"><div class="card-h"><h3>Thông tin show</h3><div class="spacer"></div>' + badge('show', s.status) + '</div><div class="card-b">' +
    '<dl class="kv"><dt>Mã show</dt><dd class="mono">' + h(s.code) + '</dd>' +
    '<dt>Khách hàng</dt><dd>' + h(s.customer || '—') + '</dd>' +
    '<dt>Địa điểm</dt><dd>' + h(s.location || '—') + '</dd>' +
    '<dt>Liên hệ</dt><dd>' + h(s.contact || '—') + '</dd>' +
    '<dt>Bắt đầu</dt><dd>' + h(dt(s.start_at)) + '</dd>' +
    '<dt>Kết thúc</dt><dd>' + h(dt(s.end_at)) + '</dd>' +
    '<dt>Phụ trách</dt><dd>' + h(d.owner_name || '—') + '</dd>' +
    '<dt>Ghi chú</dt><dd>' + h(s.note || '—') + '</dd></dl></div></div>' +
    '<div class="card"><div class="card-h"><h3>Kiểm tra đủ – thiếu</h3><div class="spacer"></div>' +
    '<button class="btn sm" id="sd-check">Kiểm tra ngay</button></div><div class="card-b">' +
    (totalShort > 0
      ? '<div class="badge red" style="font-size:12.5px">Thiếu ' + num(totalShort) + ' đơn vị ở ' + av.filter(a => N(a.shortage) > 0).length + ' thiết bị</div><div class="small muted" style="margin-top:8px">Cách xử lý: đổi lịch show, đổi thiết bị tương đương, chuyển kho, hoặc thuê ngoài.</div>'
      : '<div class="badge green" style="font-size:12.5px">Đủ thiết bị cho show</div><div class="small muted" style="margin-top:8px">Tồn kho hiện tại đáp ứng toàn bộ danh sách đã giữ chỗ.</div>') +
    '<div class="sep"></div><div class="small muted">Đã lập ' + disps.length + ' phiếu xuất cho show này.</div>' +
    '</div></div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Thiết bị cần cho show</h3><span class="muted xs">' + items.length + ' dòng</span><div class="spacer"></div>' +
    (rw('shows') ? '<button class="btn sm pri" id="sd-additem">+ Thêm thiết bị</button>' : '') + '</div><div class="card-b flush">' +
    tbl(['#', 'Thiết bị', 'Cần', 'Tổng', 'Khả dụng', 'Thiếu', 'Tình trạng', ''], avRows) + '</div></div>' +
    '<div class="grid g-2e" style="margin-top:14px">' +
    '<div class="card"><div class="card-h"><h3>Phiếu xuất của show</h3><div class="spacer"></div><a class="small" href="#/dispatches">Tất cả →</a></div><div class="card-b flush">' +
    tbl(['Mã phiếu', 'Lập lúc', 'Trạng thái', ''], dispRows) + '</div></div>' +
    '<div class="card"><div class="card-h"><h3>In lệnh điều động</h3></div><div class="card-b small muted">Bấm <b>In</b> để in phiếu thiết bị cho show (bản in chỉ gồm nội dung, không có menu).</div></div>' +
    '</div>');

  $$('#view [data-disp]').forEach(tr => tr.onclick = () => go('#/dispatches/' + tr.dataset.disp));
  $$('#view [data-delitem]').forEach(b => b.onclick = () => confirmBox('Bỏ thiết bị khỏi show?', '<div class="small">Thiết bị sẽ không còn được giữ chỗ cho show này.</div>', 'Bỏ', async () => {
    await api('/show-items/' + b.dataset.delitem, { method: 'DELETE' }); ok('Đã bỏ'); route();
  }, 'dan'));
  const ed = $('#sd-edit'); if (ed) ed.onclick = () => showForm(s, null, () => route());
  const cp = $('#sd-copy'); if (cp) cp.onclick = () => confirmBox('Sao chép show?', '<div class="small">Tạo show nháp mới với cùng danh sách thiết bị.</div>', 'Sao chép', async () => {
    const r = await api('/shows/' + id + '/copy', { method: 'POST' }); ok('Đã tạo ' + r.code); go('#/shows/' + r.id);
  });
  const chk = $('#sd-check'); if (chk) chk.onclick = async () => {
    chk.disabled = true;
    try { const r = await api('/shows/' + id + '/check', { method: 'POST' }); toast(r.shortage_count ? 'Thiếu ' + r.shortage_count + ' thiết bị — đã gửi cảnh báo' : 'Đủ thiết bị', r.shortage_count ? 'err' : 'ok'); route(); } catch (e) { errT(e); chk.disabled = false; }
  };
  const di = $('#sd-dispatch'); if (di) di.onclick = () => dispatchForm(id);
  const ai = $('#sd-additem'); if (ai) ai.onclick = () => {
    const m = modal({
      title: 'Thêm thiết bị vào show', body: '<div class="form-grid">' +
        '<div class="full"><label class="f">Thiết bị</label><select class="inp" id="ai-item">' + itemOptions() + '</select></div>' +
        '<div><label class="f">Số lượng</label><input class="inp" type="number" min="1" value="1" id="ai-qty"></div>' +
        '<div><label class="f">Kho dự kiến</label><select class="inp" id="ai-wh"><option value="0">— tự động —</option>' + whOptions() + '</select></div></div>',
      foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="ai-save">Thêm</button>'
    });
    $('#ai-save', m.root).onclick = async () => {
      try {
        await api('/shows/' + id + '/items', { method: 'POST', body: { item_id: N($('#ai-item', m.root).value), qty: N($('#ai-qty', m.root).value) || 1, warehouse_id: N($('#ai-wh', m.root).value) } });
        m.close(); ok('Đã thêm'); route();
      } catch (e) { errT(e); }
    };
  };
}
function dispatchForm(showId) {
  const m = modal({
    title: 'Lập phiếu xuất kho', body: '<div class="form-grid">' +
      '<div class="full"><label class="f">Show</label><select class="inp" id="df-show">' + showOptions(showId) + '</select></div>' +
      '<div><label class="f">Kho xuất</label><select class="inp" id="df-wh">' + whOptions() + '</select></div>' +
      '<div><label class="f">Ghi chú</label><input class="inp" id="df-note" placeholder="VD: xuất trước 1 phần"></div>' +
      '<div class="full small muted">Phiếu sẽ lấy toàn bộ danh sách thiết bị của show. Sau khi lập, phiếu đi qua bước: kho duyệt → kỹ thuật duyệt → xuất kho.</div></div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="df-save">Lập phiếu</button>'
  });
  $('#df-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const r = await api('/dispatches', { method: 'POST', body: { show_id: N($('#df-show', m.root).value), warehouse_id: N($('#df-wh', m.root).value), note: $('#df-note', m.root).value } });
      m.close(); ok('Đã lập phiếu ' + r.code); go('#/dispatches/' + r.id);
    } catch (err) { errT(err); b.disabled = false; }
  };
}

/* ============================== availability ============================== */
PAGES.availability = async function () {
  const shows = await api('/shows');
  const active = shows.filter(s => s.status !== 'cancelled' && s.status !== 'returned').slice(0, 24);
  const details = await Promise.all(active.map(s => api('/shows/' + s.id).catch(() => null)));
  const rows = details.filter(Boolean).map(d => {
    const s = d.show;
    const av = d.availability || [];
    const short = av.reduce((x, a) => x + N(a.shortage), 0);
    const shortItems = av.filter(a => N(a.shortage) > 0);
    return '<tr><td class="mono">' + h(s.code) + '</td><td><b>' + h(s.title) + '</b></td><td>' + h(dt(s.start_at)) + '</td>' +
      '<td>' + h(s.location || '—') + '</td><td class="r">' + av.length + '</td>' +
      '<td>' + (short ? '<span class="badge red">Thiếu ' + num(short) + '</span>' : '<span class="badge green">Đủ</span>') + '</td>' +
      '<td class="small muted">' + h(shortItems.slice(0, 3).map(a => a.item_name + ' −' + a.shortage).join(', ') || '—') + '</td>' +
      '<td class="r"><button class="btn xs" data-open="' + s.id + '">Chi tiết</button></td></tr>';
  });
  setView(pageHead('Kiểm tra đủ – thiếu', 'Đối chiếu tồn kho với thiết bị đã giữ chỗ cho từng show',
    '<button class="btn" id="av-scan">⟳ Quét lại tất cả</button>') +
    '<div class="card"><div class="card-h"><h3>Show đang mở</h3><span class="muted xs">' + rows.length + ' show</span></div><div class="card-b flush">' +
    tbl(['Mã', 'Show', 'Bắt đầu', 'Địa điểm', 'Số thiết bị', 'Thiếu', 'Thiếu những gì', ''], rows) + '</div></div>');
  $$('#view [data-open]').forEach(b => b.onclick = () => go('#/shows/' + b.dataset.open));
  $('#av-scan').onclick = async e => {
    const b = e.currentTarget; b.disabled = true; let bad = 0;
    try {
      for (const s of active) { const r = await api('/shows/' + s.id + '/check', { method: 'POST' }); if (r.shortage_count) bad++; }
      toast(bad ? bad + ' show thiếu thiết bị — đã tạo cảnh báo' : 'Tất cả show đều đủ thiết bị', bad ? 'err' : 'ok'); route();
    } catch (err) { errT(err); b.disabled = false; }
  };
};

/* ============================== dispatches ============================== */
PAGES.dispatches = async function (param) {
  if (param) return dispatchDetail(param);
  const rows = await api('/dispatches');
  const trows = rows.map(d => '<tr class="clk" data-d="' + d.id + '"><td class="mono">' + h(d.code) + '</td>' +
    '<td><b>' + h(d.show_title || '—') + '</b><div class="xs muted">' + h(d.show_code || '') + ' · ' + h(dt(d.start_at)) + '</div></td>' +
    '<td>' + h(d.warehouse_name || '—') + '</td><td class="r">' + num(d.qty_req) + '</td><td class="r">' + num(d.qty_issued) + '</td>' +
    '<td>' + badge('dispatch', d.status) + '</td><td>' + h(dt(d.created_at)) + '</td></tr>');
  setView(pageHead('Phiếu xuất & duyệt', 'Quy trình: lập → kho duyệt → kỹ thuật duyệt → xuất kho',
    (rw('dispatches') && isRole('warehouse', 'technician', 'director', 'accountant') ? '<button class="btn pri" id="dp-new">+ Lập phiếu xuất</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Phiếu xuất kho</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="dp-q" placeholder="Mã phiếu, show, kho…"></div></div>' +
    '<div class="card-b flush">' + tbl(['Mã', 'Show', 'Kho', 'SL yêu cầu', 'Đã xuất', 'Trạng thái', 'Lập lúc'], trows) + '</div></div>');
  bindFilter($('#dp-q'), $('#view'));
  $$('#view [data-d]').forEach(tr => tr.onclick = () => go('#/dispatches/' + tr.dataset.d));
  const nb = $('#dp-new'); if (nb) nb.onclick = () => dispatchForm();
};
async function dispatchDetail(id) {
  const d = await api('/dispatches/' + id);
  const p = d.dispatch, items = d.items || [];
  const rows = items.map(it => '<tr><td><b>' + h(it.item_name) + '</b> <span class="xs muted">' + h(it.abbr || '') + '</span></td>' +
    '<td class="r">' + num(it.qty_req) + '</td><td class="r">' + num(it.qty_issued) + '</td><td class="r">' + num(it.avail_wh) + '</td></tr>');
  const canApproveNow = rw('dispatches');
  let actions = '';
  if (p.status === 'draft') actions += '<button class="btn pri" data-act="submit">Trình duyệt</button>';
  if (p.status === 'submitted' && (isRole('warehouse', 'director'))) actions += '<button class="btn pri" data-act="approve">Kho duyệt</button>';
  if (p.status === 'wh_approved' && (isRole('technician', 'director'))) actions += '<button class="btn pri" data-act="approve">Kỹ thuật duyệt</button>';
  if ((p.status === 'tech_approved' || p.status === 'wh_approved') && isRole('warehouse', 'director')) actions += '<button class="btn grn" data-act="issue">Xuất kho</button>';
  if (p.status !== 'issued' && p.status !== 'rejected' && canApproveNow) actions += '<button class="btn dan" data-act="reject">Từ chối</button>';
  setView(pageHead('Phiếu xuất ' + p.code, (p.show_code || '') + ' · ' + (p.show_title || ''), '<button class="btn" onclick="history.back()">← Quay lại</button>') +
    '<div class="grid g-2">' +
    '<div class="card"><div class="card-h"><h3>Thông tin phiếu</h3><div class="spacer"></div>' + badge('dispatch', p.status) + '</div><div class="card-b"><dl class="kv">' +
    '<dt>Mã phiếu</dt><dd class="mono">' + h(p.code) + '</dd>' +
    '<dt>Show</dt><dd>' + h(p.show_code || '') + ' · ' + h(p.show_title || '') + '</dd>' +
    '<dt>Kho xuất</dt><dd>' + h(p.warehouse_name || '—') + '</dd>' +
    '<dt>Ngày show</dt><dd>' + h(dt(p.start_at)) + '</dd>' +
    '<dt>Địa điểm</dt><dd>' + h(p.location || '—') + '</dd>' +
    '<dt>Lập lúc</dt><dd>' + h(dt(p.created_at)) + '</dd>' +
    '<dt>Ghi chú</dt><dd>' + h(p.note || '—') + '</dd>' +
    (p.reject_reason ? '<dt>Từ chối</dt><dd style="color:#b91c1c">' + h(p.reject_reason) + '</dd>' : '') +
    '</dl></div></div>' +
    '<div class="card"><div class="card-h"><h3>Duyệt & xuất kho</h3></div><div class="card-b"><div class="btn-row">' + (actions || '<span class="muted small">Không có thao tác cho trạng thái này.</span>') + '</div>' +
    '<div class="sep"></div><div class="small muted">Xuất kho sẽ trừ tồn khả dụng, ghi thẻ kho và tự tạo biên bản bàn giao kho → người phụ trách show.</div></div></div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Thiết bị trên phiếu</h3><span class="muted xs">' + items.length + ' dòng</span></div><div class="card-b flush">' +
    tbl(['Thiết bị', 'Yêu cầu', 'Đã xuất', 'Tồn khả dụng ở kho'], rows) + '</div></div>');
  $$('#view [data-act]').forEach(b => b.onclick = async () => {
    const act = b.dataset.act;
    if (act === 'reject') {
      confirmBox('Từ chối phiếu ' + p.code, '<label class="f">Lý do</label><input class="inp" id="rj-reason" placeholder="VD: thiếu máy, sai kho…">', 'Từ chối', async () => {
        await api('/dispatches/' + id + '/reject', { method: 'POST', body: { reason: $('#rj-reason').value } }); ok('Đã từ chối'); route();
      }, 'dan');
      return;
    }
    if (act === 'issue' && !confirm('Xuất kho cho phiếu ' + p.code + '?')) return;
    b.disabled = true;
    try { await api('/dispatches/' + id + '/' + act, { method: 'POST' }); ok(act === 'issue' ? 'Đã xuất kho' : 'Đã duyệt'); route(); } catch (e) { errT(e); b.disabled = false; }
  });
}

/* ============================== handovers ============================== */
PAGES.handovers = async function (param) {
  if (param) return handoverDetail(param);
  const rows = await api('/handovers');
  const rows2 = rows.map(x => '<tr class="clk" data-h="' + x.id + '"><td class="mono">' + h(x.code) + '</td>' +
    '<td>' + h(({ issue: 'Kho → show', transfer: 'Chuyển tiếp', other: 'Khác' })[x.htype] || x.htype) + '</td>' +
    '<td><b>' + h(x.show_title || '—') + '</b><div class="xs muted">' + h(x.show_code || '') + '</div></td>' +
    '<td>' + h(x.from_name || '—') + '</td><td>' + h(x.to_name || '—') + '</td>' +
    '<td class="r">' + num(x.qty_total) + '</td><td>' + badge('handover', x.status) + '</td><td>' + h(dt(x.created_at)) + '</td></tr>');
  setView(pageHead('Bàn giao & nhận', 'Ai giao, ai nhận, giữ máy nào, show nào',
    (rw('handovers') ? '<button class="btn pri" id="hv-new">+ Tạo bàn giao</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Biên bản bàn giao</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="hv-q" placeholder="Mã, người, show…"></div></div>' +
    '<div class="card-b flush">' + tbl(['Mã', 'Loại', 'Show', 'Bên giao', 'Bên nhận', 'SL', 'Trạng thái', 'Lúc'], rows2) + '</div></div>');
  bindFilter($('#hv-q'), $('#view'));
  $$('#view [data-h]').forEach(tr => tr.onclick = () => go('#/handovers/' + tr.dataset.h));
  const nb = $('#hv-new'); if (nb) nb.onclick = handoverForm;
};
function handoverForm() {
  const m = modal({
    title: 'Tạo biên bản bàn giao', wide: true,
    body: '<div class="form-grid">' +
      '<div class="full"><label class="f">Show</label><select class="inp" id="hv-show">' + showOptions() + '</select></div>' +
      '<div><label class="f">Bên nhận</label><select class="inp" id="hv-to"><option value="">— chọn —</option>' + userOptions() + '</select></div>' +
      '<div><label class="f">Loại</label><select class="inp" id="hv-type"><option value="transfer">Chuyển tiếp</option><option value="issue">Kho → show</option><option value="other">Khác</option></select></div>' +
      '<div class="full"><label class="f">Ghi chú</label><input class="inp" id="hv-note"></div>' +
      '<div class="full"><label class="f">Thiết bị (lấy theo show, sửa số lượng nếu cần)</label><div id="hv-items" class="small muted">Chọn show để tải danh sách…</div></div></div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="hv-save">Tạo biên bản</button>'
  });
  const loadItems = async () => {
    const sid = N($('#hv-show', m.root).value);
    const box = $('#hv-items', m.root);
    if (!sid) { box.innerHTML = '<span class="muted">Chọn show…</span>'; return; }
    try {
      const d = await api('/shows/' + sid);
      const its = d.items || [];
      box.innerHTML = its.length ? '<table class="tbl" style="margin-top:6px"><thead><tr><th>Thiết bị</th><th style="width:110px">SL giao</th></tr></thead><tbody>' +
        its.map(i => '<tr><td>' + h(i.item_name) + ' <span class="xs muted">' + h(i.abbr || '') + '</span></td><td><input class="inp" type="number" min="0" value="' + N(i.qty) + '" data-item="' + i.item_id + '"></td></tr>').join('') + '</tbody></table>'
        : '<span class="muted">Show chưa có thiết bị.</span>';
    } catch (e) { box.innerHTML = '<span class="muted">' + h(e.message) + '</span>'; }
  };
  $('#hv-show', m.root).onchange = loadItems;
  loadItems();
  $('#hv-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const items = $$('#hv-items [data-item]', m.root).map(i => ({ item_id: N(i.dataset.item), qty: N(i.value) })).filter(i => i.qty > 0);
    try {
      const r = await api('/handovers', { method: 'POST', body: { htype: $('#hv-type', m.root).value, show_id: N($('#hv-show', m.root).value), to_user: N($('#hv-to', m.root).value), note: $('#hv-note', m.root).value, items } });
      m.close(); ok('Đã tạo ' + r.code); go('#/handovers/' + r.id);
    } catch (err) { errT(err); b.disabled = false; }
  };
}
async function handoverDetail(id) {
  const d = await api('/handovers/' + id);
  const p = d.handover, items = d.items || [];
  const rows = items.map(i => '<tr><td><b>' + h(i.item_name) + '</b> <span class="xs muted">' + h(i.abbr || '') + '</span></td><td class="r">' + num(i.qty) + '</td><td>' + badge('condition', i.condition || 'ok') + '</td><td class="muted small">' + h(i.note || '—') + '</td></tr>');
  let acts = '';
  if (p.status === 'pending') acts = '<button class="btn grn" data-act="confirm">Xác nhận đã nhận</button><button class="btn dan" data-act="reject">Từ chối</button>';
  setView(pageHead('Bàn giao ' + p.code, (p.show_code || '') + ' · ' + (p.show_title || ''), '<button class="btn" onclick="history.back()">← Quay lại</button>') +
    '<div class="grid g-2"><div class="card"><div class="card-h"><h3>Thông tin</h3><div class="spacer"></div>' + badge('handover', p.status) + '</div><div class="card-b"><dl class="kv">' +
    '<dt>Mã</dt><dd class="mono">' + h(p.code) + '</dd><dt>Loại</dt><dd>' + h(p.htype) + '</dd>' +
    '<dt>Show</dt><dd>' + h(p.show_code || '') + ' ' + h(p.show_title || '') + '</dd>' +
    '<dt>Bên giao</dt><dd>' + h(d.from_name || '—') + '</dd><dt>Bên nhận</dt><dd>' + h(d.to_name || '—') + '</dd>' +
    '<dt>Lúc</dt><dd>' + h(dt(p.created_at)) + '</dd><dt>Ghi chú</dt><dd>' + h(p.note || '—') + '</dd></dl></div></div>' +
    '<div class="card"><div class="card-h"><h3>Xác nhận</h3></div><div class="card-b"><div class="btn-row">' + (acts || '<span class="muted small">Không có thao tác.</span>') + '</div>' +
    '<div class="sep"></div><div class="small muted">Xác nhận hai bên giúp hệ thống biết chính xác ai đang giữ thiết bị nào.</div></div></div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Thiết bị bàn giao</h3><span class="muted xs">' + items.length + '</span></div><div class="card-b flush">' +
    tbl(['Thiết bị', 'Số lượng', 'Tình trạng', 'Ghi chú'], rows) + '</div></div>');
  $$('#view [data-act], #view [data-act]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try { await api('/handovers/' + id + '/' + b.dataset.act, { method: 'POST' }); ok('Đã cập nhật'); route(); } catch (e) { errT(e); b.disabled = false; }
  });
}

/* ============================== returns ============================== */
PAGES.returns = async function (param) {
  if (param) return returnDetail(param);
  const rows = await api('/returns');
  const rows2 = rows.map(x => '<tr class="clk" data-r="' + x.id + '"><td class="mono">' + h(x.code) + '</td>' +
    '<td><b>' + h(x.show_title || '—') + '</b><div class="xs muted">' + h(x.show_code || '') + '</div></td>' +
    '<td>' + h(x.warehouse_name || '—') + '</td><td class="r">' + num(x.qty_returned) + '</td>' +
    '<td>' + badge('return', x.status) + '</td><td>' + h(dt(x.created_at)) + '</td></tr>');
  setView(pageHead('Trả đồ & tình trạng', 'Ghi số thực trả, phụ kiện, tình trạng — kho xác nhận để cộng lại tồn',
    (rw('returns') ? '<button class="btn pri" id="rt-new">+ Lập phiếu trả</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Phiếu trả</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="rt-q" placeholder="Mã, show, kho…"></div></div>' +
    '<div class="card-b flush">' + tbl(['Mã', 'Show', 'Kho nhận', 'SL trả', 'Trạng thái', 'Lập lúc'], rows2) + '</div></div>');
  bindFilter($('#rt-q'), $('#view'));
  $$('#view [data-r]').forEach(tr => tr.onclick = () => go('#/returns/' + tr.dataset.r));
  const nb = $('#rt-new'); if (nb) nb.onclick = returnForm;
};
function returnForm() {
  const m = modal({
    title: 'Lập phiếu trả thiết bị', wide: true,
    body: '<div class="form-grid">' +
      '<div class="full"><label class="f">Show</label><select class="inp" id="rt-show">' + showOptions() + '</select></div>' +
      '<div><label class="f">Kho nhận</label><select class="inp" id="rt-wh"><option value="0">— theo phiếu xuất —</option>' + whOptions() + '</select></div>' +
      '<div><label class="f">Ghi chú</label><input class="inp" id="rt-note"></div>' +
      '<div class="full"><label class="f">Thiết bị trả</label><div id="rt-items" class="small muted">Chọn show…</div></div></div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="rt-save">Gửi phiếu trả</button>'
  });
  const load = async () => {
    const sid = N($('#rt-show', m.root).value), box = $('#rt-items', m.root);
    if (!sid) return;
    try {
      const d = await api('/shows/' + sid);
      const its = d.items || [];
      box.innerHTML = its.length ? '<table class="tbl" style="margin-top:6px"><thead><tr><th>Thiết bị</th><th style="width:95px">Thực trả</th><th style="width:130px">Tình trạng</th><th>Ghi chú</th></tr></thead><tbody>' +
        its.map(i => '<tr><td>' + h(i.item_name) + ' <span class="xs muted">' + h(i.abbr || '') + '</span></td>' +
          '<td><input class="inp" type="number" min="0" value="' + N(i.qty) + '" data-item="' + i.item_id + '" data-qty></td>' +
          '<td><select class="inp" data-cond data-item="' + i.item_id + '"><option value="ok">Tốt</option><option value="broken">Hỏng</option><option value="missing">Thiếu</option></select></td>' +
          '<td><input class="inp" data-note data-item="' + i.item_id + '" placeholder=""></td></tr>').join('') + '</tbody></table>' +
        '<div class="small muted" style="margin-top:8px">Máy "Hỏng" sẽ vào nhóm chờ sửa và không tính là khả dụng.</div>'
        : '<span class="muted">Show chưa có thiết bị.</span>';
    } catch (e) { box.innerHTML = '<span class="muted">' + h(e.message) + '</span>'; }
  };
  $('#rt-show', m.root).onchange = load; load();
  $('#rt-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const items = $$('#rt-items [data-qty]', m.root).map(q => ({
      item_id: N(q.dataset.item), qty_returned: N(q.value),
      condition: ($('#rt-items [data-cond][data-item="' + q.dataset.item + '"]', m.root) || {}).value || 'ok',
      note: ($('#rt-items [data-note][data-item="' + q.dataset.item + '"]', m.root) || {}).value || ''
    })).filter(x => x.qty_returned > 0);
    try {
      const r = await api('/returns', { method: 'POST', body: { show_id: N($('#rt-show', m.root).value), warehouse_id: N($('#rt-wh', m.root).value), note: $('#rt-note', m.root).value, items } });
      m.close(); ok('Đã lập phiếu ' + r.code); go('#/returns/' + r.id);
    } catch (err) { errT(err); b.disabled = false; }
  };
}
async function returnDetail(id) {
  const d = await api('/returns/' + id);
  const p = d['return'], items = d.items || [];
  const rows = items.map(i => '<tr><td><b>' + h(i.item_name) + '</b> <span class="xs muted">' + h(i.abbr || '') + '</span></td>' +
    '<td class="r">' + num(i.qty_expected) + '</td><td class="r">' + num(i.qty_returned) + '</td><td>' + badge('condition', i.condition || 'ok') + '</td><td class="muted small">' + h(i.note || '—') + '</td></tr>');
  setView(pageHead('Phiếu trả ' + p.code, (p.show_code || '') + ' · ' + (p.show_title || ''), '<button class="btn" onclick="history.back()">← Quay lại</button>') +
    '<div class="grid g-2"><div class="card"><div class="card-h"><h3>Thông tin</h3><div class="spacer"></div>' + badge('return', p.status) + '</div><div class="card-b"><dl class="kv">' +
    '<dt>Mã</dt><dd class="mono">' + h(p.code) + '</dd><dt>Show</dt><dd>' + h(p.show_code || '') + ' ' + h(p.show_title || '') + '</dd>' +
    '<dt>Kho nhận</dt><dd>' + h(p.warehouse_name || '—') + '</dd><dt>Lập lúc</dt><dd>' + h(dt(p.created_at)) + '</dd>' +
    '<dt>Ghi chú</dt><dd>' + h(p.note || '—') + '</dd></dl></div></div>' +
    '<div class="card"><div class="card-h"><h3>Xác nhận nhận lại</h3></div><div class="card-b">' +
    (p.status === 'confirmed' ? '<div class="badge green">Đã xác nhận — tồn kho đã cộng lại</div>'
      : (rw('returns') && isRole('warehouse', 'technician', 'director') ? '<button class="btn grn" id="rt-confirm">Xác nhận đã nhận & cộng tồn</button>' : '<div class="muted small">Chờ kho/kỹ thuật xác nhận.</div>')) +
    '</div></div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Chi tiết trả</h3></div><div class="card-b flush">' +
    tbl(['Thiết bị', 'SL xuất', 'Thực trả', 'Tình trạng', 'Ghi chú'], rows) + '</div></div>');
  const b = $('#rt-confirm');
  if (b) b.onclick = async () => {
    b.disabled = true;
    try { await api('/returns/' + id + '/confirm', { method: 'POST' }); ok('Đã cộng tồn kho'); route(); } catch (e) { errT(e); b.disabled = false; }
  };
}

/* ============================== repairs ============================== */
const REPAIR_COLS = [
  ['new', 'Mới báo'], ['accepted', 'Đã tiếp nhận'], ['waiting_parts', 'Chờ phụ tùng'],
  ['waiting_funds', 'Chờ kinh phí'], ['done', 'Đã sửa xong'], ['verified', 'Đã kiểm đạt'], ['unrepairable', 'Không sửa được']
];
PAGES.repairs = async function () {
  const rows = await api('/repairs');
  const cols = REPAIR_COLS.map(([k, label]) => {
    const list = rows.filter(r => r.status === k);
    return '<div class="kan-col"><h5><span>' + h(label) + '</span><span>' + list.length + '</span></h5>' +
      list.map(r => '<div class="kan-card" data-r="' + r.id + '"><div class="t">' + h(r.item_name || '') + ' <span class="xs muted">×' + num(r.qty) + '</span></div>' +
        '<div class="m">' + h(r.code) + ' · ' + h(r.show_code || 'chưa gắn show') + '</div>' +
        '<div class="m">' + h((r.description || '').slice(0, 60)) + '</div>' +
        (r.tech_name ? '<div class="m">KT: ' + h(r.tech_name) + '</div>' : '') + '</div>').join('') +
      '</div>';
  });
  setView(pageHead('Báo hỏng & sửa chữa', 'Máy nào hỏng, lỗi gì, ai sửa, khi nào xong', (rw('repairs') ? '<button class="btn pri" id="rp-new">+ Báo hỏng</button>' : '')) +
    '<div class="kan">' + cols.join('') + '</div>' +
    '<div class="card" style="margin-top:16px"><div class="card-h"><h3>Danh sách sửa chữa</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="rp-q" placeholder="Mã, thiết bị, lỗi…"></div></div><div class="card-b flush">' +
    tbl(['Mã', 'Thiết bị', 'SL', 'Mô tả lỗi', 'Trạng thái', 'Kỹ thuật', 'Hẹn', 'Chi phí', 'Báo lúc'],
      rows.map(r => '<tr class="clk" data-r="' + r.id + '"><td class="mono">' + h(r.code) + '</td><td><b>' + h(r.item_name || '') + '</b> <span class="xs muted">' + h(r.abbr || '') + '</span></td>' +
        '<td class="r">' + num(r.qty) + '</td><td class="small">' + h((r.description || '').slice(0, 70)) + '</td><td>' + badge('repair', r.status) + '</td>' +
        '<td>' + h(r.tech_name || '—') + '</td><td>' + h(dOnly(r.due_date)) + '</td><td class="r">' + money(r.cost) + '</td><td class="xs muted">' + h(dt(r.created_at)) + '</td></tr>')) +
    '</div></div>');
  bindFilter($('#rp-q'), $('#view'));
  $$('#view [data-r]').forEach(el => el.onclick = () => repairModal(el.dataset.r));
  const nb = $('#rp-new'); if (nb) nb.onclick = repairForm;
};
function repairForm() {
  const m = modal({
    title: 'Báo hỏng thiết bị', wide: true,
    body: '<div class="form-grid">' +
      '<div class="full"><label class="f">Thiết bị</label><select class="inp" id="rf-item">' + itemOptions() + '</select></div>' +
      '<div><label class="f">Số lượng</label><input class="inp" type="number" min="1" value="1" id="rf-qty"></div>' +
      '<div><label class="f">Show liên quan</label><select class="inp" id="rf-show"><option value="0">— không —</option>' + showOptions() + '</select></div>' +
      '<div><label class="f">Vị trí lỗi</label><input class="inp" id="rf-pos" placeholder="VD: cổng DMX, nguồn, đèn số 3"></div>' +
      '<div><label class="f">Hẹn hoàn thành</label><input class="inp" type="date" id="rf-due"></div>' +
      '<div class="full"><label class="f">Mô tả lỗi *</label><textarea class="inp" id="rf-desc" placeholder="Triệu chứng, khi nào phát hiện…"></textarea></div>' +
      '</div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="rf-save">Gửi báo hỏng</button>'
  });
  $('#rf-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const body = {
      item_id: N($('#rf-item', m.root).value), qty: N($('#rf-qty', m.root).value) || 1,
      show_id: N($('#rf-show', m.root).value) || 0, description: $('#rf-desc', m.root).value.trim(),
      fault_pos: $('#rf-pos', m.root).value, due_date: $('#rf-due', m.root).value
    };
    if (!body.description) { toast('Nhập mô tả lỗi', 'err'); b.disabled = false; return; }
    try { await api('/repairs', { method: 'POST', body }); m.close(); ok('Đã ghi nhận báo hỏng'); route(); } catch (err) { errT(err); b.disabled = false; }
  };
}
async function repairModal(id) {
  const rows = await api('/repairs');
  const r = rows.find(x => String(x.id) === String(id));
  if (!r) return;
  const m = modal({
    title: 'Sửa chữa ' + r.code, wide: true,
    body: '<div class="grid g-2e"><div><dl class="kv">' +
      '<dt>Thiết bị</dt><dd>' + h(r.item_name || '') + '</dd><dt>Số lượng</dt><dd>' + num(r.qty) + '</dd>' +
      '<dt>Show</dt><dd>' + h(r.show_code || '—') + '</dd><dt>Vị trí lỗi</dt><dd>' + h(r.fault_pos || '—') + '</dd>' +
      '<dt>Báo bởi</dt><dd>' + h(r.reporter_name || '—') + '</dd><dt>Báo lúc</dt><dd>' + h(dt(r.created_at)) + '</dd>' +
      '<dt>Kỹ thuật</dt><dd>' + h(r.tech_name || '—') + '</dd><dt>Hẹn</dt><dd>' + h(dOnly(r.due_date)) + '</dd>' +
      '<dt>Chi phí</dt><dd>' + money(r.cost) + '</dd><dt>Trạng thái</dt><dd>' + badge('repair', r.status) + '</dd>' +
      '</dl></div><div><label class="f">Mô tả lỗi</label><div class="small" style="background:#f7f9fd;border-radius:9px;padding:10px">' + h(r.description || '—') + '</div>' +
      (r.note ? '<label class="f" style="margin-top:10px">Ghi chú xử lý</label><div class="small" style="background:#f7f9fd;border-radius:9px;padding:10px">' + h(r.note) + '</div>' : '') + '</div></div>' +
      '<div class="sep"></div><div class="form-grid">' +
      '<div><label class="f">Kỹ thuật phụ trách</label><select class="inp" id="rm-tech"><option value="0">— chưa —</option>' + userOptions(r.technician_id) + '</select></div>' +
      '<div><label class="f">Hẹn hoàn thành</label><input class="inp" type="date" id="rm-due" value="' + h(r.due_date || '') + '"></div>' +
      '<div><label class="f">Chi phí (đ)</label><input class="inp" type="number" id="rm-cost" value="' + N(r.cost) + '"></div>' +
      '<div><label class="f">Trạng thái</label><select class="inp" id="rm-status">' + REPAIR_COLS.map(c => '<option value="' + c[0] + '"' + (r.status === c[0] ? ' selected' : '') + '>' + c[1] + '</option>').join('') + '</select></div>' +
      '<div class="full"><label class="f">Ghi chú xử lý</label><textarea class="inp" id="rm-note">' + h(r.note || '') + '</textarea></div>' +
      '</div>',
    foot: '<button class="btn" data-x>Đóng</button>' +
      (rw('repairs') ? '<button class="btn" id="rm-save">Lưu cập nhật</button>' : '') +
      (rw('repairs') && isRole('technician', 'warehouse', 'director') && r.status !== 'verified' ? '<button class="btn grn" id="rm-verify">Xác nhận sửa đạt</button>' : '')
  });
  const sv = $('#rm-save', m.root);
  if (sv) sv.onclick = async () => {
    try {
      await api('/repairs/' + id, { method: 'PUT', body: {
        status: $('#rm-status', m.root).value, technician_id: N($('#rm-tech', m.root).value),
        due_date: $('#rm-due', m.root).value, cost: N($('#rm-cost', m.root).value), note: $('#rm-note', m.root).value
      } });
      m.close(); ok('Đã cập nhật'); route();
    } catch (e) { errT(e); }
  };
  const vf = $('#rm-verify', m.root);
  if (vf) vf.onclick = async () => {
    vf.disabled = true;
    try { await api('/repairs/' + id + '/verify', { method: 'POST' }); m.close(); ok('Máy đã về danh sách khả dụng'); route(); } catch (e) { errT(e); vf.disabled = false; }
  };
}

/* ============================== purchases ============================== */
PAGES.purchases = async function () {
  const rows = await api('/purchases');
  const trows = rows.map(p => {
    const acts = [];
    if (rw('purchases')) {
      if (isRole('accountant', 'director') && p.status === 'requested') acts.push('<button class="btn xs" data-a="accounting" data-id="' + p.id + '">Xử lý</button>');
      if (isRole('director') && p.status === 'processing') acts.push('<button class="btn xs grn" data-a="approve" data-id="' + p.id + '">Duyệt</button>');
      if (isRole('accountant', 'director') && (p.status === 'approved' || p.status === 'processing')) acts.push('<button class="btn xs" data-a="pay" data-id="' + p.id + '">Thanh toán</button>');
      if (isRole('warehouse', 'technician', 'director') && (p.status === 'paid' || p.status === 'approved')) acts.push('<button class="btn xs" data-a="receive" data-id="' + p.id + '">Kiểm nhận</button>');
      if (isRole('director', 'accountant') && p.status !== 'received' && p.status !== 'rejected') acts.push('<button class="btn xs dan" data-a="reject" data-id="' + p.id + '">Từ chối</button>');
    }
    return '<tr><td class="mono">' + h(p.code) + '</td><td><b>' + h(p.item_name || '') + '</b><div class="xs muted">' + h(p.kind) + '</div></td>' +
      '<td class="r">' + num(p.qty) + '</td><td class="r">' + money(p.est_cost) + '</td><td class="r">' + money(p.actual_cost) + '</td>' +
      '<td>' + badge('purchase', p.status) + '</td><td class="small">' + h(p.supplier || '—') + '</td><td class="xs">' + h(p.requester || '—') + '</td>' +
      '<td class="r nowrap">' + acts.join(' ') + '</td></tr>';
  });
  setView(pageHead('Mua phụ tùng & thiết bị', 'Kỹ thuật đề nghị → kế toán xử lý → giám đốc duyệt → thanh toán → kiểm nhận nhập kho',
    (rw('purchases') ? '<button class="btn pri" id="pu-new">+ Đề nghị mua</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Đề nghị mua</h3><span class="muted xs">' + rows.length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="pu-q" placeholder="Mã, tên, NCC…"></div></div><div class="card-b flush">' +
    tbl(['Mã', 'Nội dung', 'SL', 'Dự toán', 'Thực chi', 'Trạng thái', 'NCC', 'Người đề nghị', ''], trows) + '</div></div>');
  bindFilter($('#pu-q'), $('#view'));
  const nb = $('#pu-new'); if (nb) nb.onclick = purchaseForm;
  $$('#view [data-a]').forEach(b => b.onclick = () => purchaseAction(b.dataset.a, N(b.dataset.id)));
};
function purchaseForm() {
  const m = modal({
    title: 'Đề nghị mua', wide: true,
    body: '<div class="form-grid">' +
      '<div><label class="f">Loại</label><select class="inp" id="pf-kind"><option value="part">Phụ tùng</option><option value="device">Thiết bị</option><option value="material">Vật tư</option></select></div>' +
      '<div><label class="f">Số lượng</label><input class="inp" type="number" min="1" value="1" id="pf-qty"></div>' +
      '<div class="full"><label class="f">Chọn thiết bị có sẵn (hoặc bỏ trống và nhập tên bên dưới)</label><select class="inp" id="pf-item"><option value="0">— không —</option>' + itemOptions() + '</select></div>' +
      '<div class="full"><label class="f">Tên phụ tùng / nội dung</label><input class="inp" id="pf-name" placeholder="VD: Bóng đèn LED 19 chân, cầu chì 20A…"></div>' +
      '<div><label class="f">Dự toán (đ)</label><input class="inp" type="number" id="pf-cost" value="0"></div>' +
      '<div><label class="f">Ghi chú</label><input class="inp" id="pf-note"></div></div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="pf-save">Gửi đề nghị</button>'
  });
  $('#pf-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    try {
      await api('/purchases', { method: 'POST', body: {
        kind: $('#pf-kind', m.root).value, item_id: N($('#pf-item', m.root).value),
        item_name: $('#pf-name', m.root).value.trim(), qty: N($('#pf-qty', m.root).value) || 1,
        est_cost: N($('#pf-cost', m.root).value), note: $('#pf-note', m.root).value
      } });
      m.close(); ok('Đã gửi đề nghị'); route();
    } catch (err) { errT(err); b.disabled = false; }
  };
}
function purchaseAction(act, id) {
  const bodies = {
    accounting: '<div class="form-grid"><div><label class="f">Dự toán (đ)</label><input class="inp" type="number" id="pa-cost" value="0"></div>' +
      '<div><label class="f">Nhà cung cấp</label><input class="inp" id="pa-sup"></div>' +
      '<div><label class="f">Hình thức</label><select class="inp" id="pa-method"><option value="cash">Tiền mặt</option><option value="bank">Chuyển khoản</option><option value="qr">QR</option></select></div>' +
      '<div><label class="f">Số tham chiếu</label><input class="inp" id="pa-ref"></div>' +
      '<div class="full"><label class="f">Ghi chú</label><input class="inp" id="pa-note"></div></div>',
    pay: '<div class="form-grid"><div><label class="f">Số tiền thực chi (đ)</label><input class="inp" type="number" id="pa-cost" value="0"></div>' +
      '<div><label class="f">Hình thức</label><select class="inp" id="pa-method"><option value="cash">Tiền mặt</option><option value="bank">Chuyển khoản</option><option value="qr">QR</option></select></div>' +
      '<div class="full"><label class="f">Mã giao dịch</label><input class="inp" id="pa-ref"></div></div>',
    receive: '<div class="form-grid"><div><label class="f">Kho nhập</label><select class="inp" id="pa-wh">' + whOptions() + '</select></div>' +
      '<div><label class="f">Số lượng nhận</label><input class="inp" type="number" id="pa-qty" value="1"></div>' +
      '<div class="full"><label class="f">Gắn vào thiết bị (nếu có)</label><select class="inp" id="pa-item"><option value="0">— không —</option>' + itemOptions() + '</select></div></div>',
    reject: '<label class="f">Lý do</label><input class="inp" id="pa-reason" placeholder="VD: chưa cần, giá cao…">'
  };
  const titles = { accounting: 'Kế toán xử lý đề nghị', approve: 'Duyệt đề nghị mua', pay: 'Xác nhận thanh toán', receive: 'Kiểm nhận & nhập kho', reject: 'Từ chối đề nghị' };
  const m = modal({
    title: titles[act], body: bodies[act] || '<div class="small muted">Xác nhận thao tác?</div>',
    foot: '<button class="btn" data-x>Đóng</button><button class="btn ' + (act === 'reject' ? 'dan' : 'pri') + '" id="pa-go">Xác nhận</button>'
  });
  $('#pa-go', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const pick = s => { const el = $(s, m.root); return el ? el.value : ''; };
    let body = {};
    if (act === 'accounting') body = { est_cost: N(pick('#pa-cost')), supplier: pick('#pa-sup'), pay_method: pick('#pa-method'), pay_ref: pick('#pa-ref'), note: pick('#pa-note') };
    if (act === 'pay') body = { actual_cost: N(pick('#pa-cost')), pay_method: pick('#pa-method'), pay_ref: pick('#pa-ref') };
    if (act === 'receive') body = { warehouse_id: N(pick('#pa-wh')), qty: N(pick('#pa-qty')), item_id: N(pick('#pa-item')) };
    if (act === 'reject') body = { reason: pick('#pa-reason') };
    try { await api('/purchases/' + id + '/' + act, { method: 'POST', body }); m.close(); ok('Đã cập nhật'); route(); } catch (err) { errT(err); b.disabled = false; }
  };
}

/* ============================== finance ============================== */
PAGES.finance = async function () {
  const [repairs, purchases] = await Promise.all([api('/repairs'), api('/purchases')]);
  const rcost = repairs.reduce((x, r) => x + N(r.cost), 0);
  const pcost = purchases.reduce((x, p) => x + N(p.actual_cost || p.est_cost), 0);
  const unpaid = purchases.filter(p => p.status !== 'paid' && p.status !== 'received' && p.status !== 'rejected');
  const rows = repairs.filter(r => N(r.cost) > 0).map(r => '<tr><td class="mono">' + h(r.code) + '</td><td>Sửa chữa</td><td>' + h(r.item_name || '') + '</td>' +
    '<td class="r">' + money(r.cost) + '</td><td>' + badge('repair', r.status) + '</td><td class="xs muted">' + h(dt(r.created_at)) + '</td></tr>')
    .concat(purchases.map(p => '<tr><td class="mono">' + h(p.code) + '</td><td>Mua sắm</td><td>' + h(p.item_name || '') + '</td>' +
      '<td class="r">' + money(p.actual_cost || p.est_cost) + '</td><td>' + badge('purchase', p.status) + '</td><td class="xs muted">' + h(dt(p.created_at)) + '</td></tr>'));
  setView(pageHead('Chi phí & thanh toán', 'Chi phí sửa chữa, mua sắm, công nợ nhà cung cấp',
    '<a class="btn" href="/api/reports/cost" download>⬇ Xuất CSV chi phí</a>') +
    '<div class="grid g-kpi">' +
    '<div class="kpi k-red"><div class="stripe"></div><div class="lab">Chi phí sửa chữa</div><div class="val">' + num(rcost) + '</div><div class="hint">đồng</div></div>' +
    '<div class="kpi k-amber"><div class="stripe"></div><div class="lab">Chi phí mua sắm</div><div class="val">' + num(pcost) + '</div><div class="hint">đồng</div></div>' +
    '<div class="kpi k-blue"><div class="stripe"></div><div class="lab">Phiếu mua chưa thanh toán</div><div class="val">' + unpaid.length + '</div><div class="hint">cần theo dõi</div></div>' +
    '<div class="kpi k-gray"><div class="stripe"></div><div class="lab">Tổng chi</div><div class="val">' + num(rcost + pcost) + '</div><div class="hint">đồng</div></div>' +
    '</div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Sổ chi phí</h3><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="fi-q" placeholder="Mã, thiết bị…"></div></div><div class="card-b flush">' +
    tbl(['Mã', 'Loại', 'Nội dung', 'Số tiền', 'Trạng thái', 'Thời gian'], rows) + '</div></div>');
  bindFilter($('#fi-q'), $('#view'));
};

/* ============================== stocktakes ============================== */
PAGES.stocktakes = async function (param) {
  if (param) return stocktakeDetail(param);
  const rows = await api('/stocktakes');
  const trows = rows.map(s => '<tr class="clk" data-s="' + s.id + '"><td class="mono">' + h(s.code) + '</td><td>' + h(s.warehouse_name || '—') + '</td>' +
    '<td>' + h(dOnly(s.plan_date)) + '</td><td>' + h(s.assignee || '—') + '</td>' +
    '<td class="r">' + num(s.counted) + ' / ' + num(s.item_count) + '</td><td>' + badge('stocktake', s.status) + '</td></tr>');
  setView(pageHead('Kiểm kê định kỳ', 'Chu kỳ khuyến nghị 90 ngày/lần cho mỗi kho',
    (rw('stocktakes') ? '<button class="btn pri" id="st-new">+ Tạo đợt kiểm kê</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Đợt kiểm kê</h3><span class="muted xs">' + rows.length + '</span></div><div class="card-b flush">' +
    tbl(['Mã', 'Kho', 'Ngày kế hoạch', 'Phụ trách', 'Đã kiểm', 'Trạng thái'], trows) + '</div></div>');
  $$('#view [data-s]').forEach(tr => tr.onclick = () => go('#/stocktakes/' + tr.dataset.s));
  const nb = $('#st-new'); if (nb) nb.onclick = () => {
    const m = modal({
      title: 'Tạo đợt kiểm kê', body: '<div class="form-grid">' +
        '<div class="full"><label class="f">Kho</label><select class="inp" id="sk-wh">' + whOptions() + '</select></div>' +
        '<div><label class="f">Ngày kế hoạch</label><input class="inp" type="date" id="sk-date" value="' + new Date().toISOString().slice(0, 10) + '"></div>' +
        '<div><label class="f">Người phụ trách</label><select class="inp" id="sk-user">' + userOptions(uid()) + '</select></div>' +
        '<div class="full"><label class="f">Ghi chú</label><input class="inp" id="sk-note"></div></div>',
      foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="sk-save">Tạo đợt</button>'
    });
    $('#sk-save', m.root).onclick = async e => {
      const b = e.currentTarget; b.disabled = true;
      try {
        const r = await api('/stocktakes', { method: 'POST', body: { warehouse_id: N($('#sk-wh', m.root).value), plan_date: $('#sk-date', m.root).value, assigned_to: N($('#sk-user', m.root).value), note: $('#sk-note', m.root).value } });
        m.close(); ok('Đã tạo ' + r.code); go('#/stocktakes/' + r.id);
      } catch (err) { errT(err); b.disabled = false; }
    };
  };
};
async function stocktakeDetail(id) {
  const d = await api('/stocktakes/' + id);
  const s = d.stocktake, items = d.items || [];
  const rows = items.map(i => {
    const act = N(i.actual_qty), sys = N(i.system_qty);
    const diff = act < 0 ? null : act - sys;
    return '<tr><td><b>' + h(i.item_name) + '</b> <span class="xs muted">' + h(i.abbr || '') + '</span></td>' +
      '<td class="r">' + num(sys) + '</td>' +
      '<td class="r"><input class="inp" style="width:90px;text-align:right" type="number" min="0" data-act-item="' + i.item_id + '" value="' + (act < 0 ? '' : act) + '"></td>' +
      '<td class="r">' + (diff === null ? '<span class="muted">—</span>' : diff === 0 ? '<span class="badge green">0</span>' : '<span class="badge red">' + (diff > 0 ? '+' : '') + num(diff) + '</span>') + '</td>' +
      '<td><input class="inp" data-reason-item="' + i.item_id + '" value="' + h(i.reason || '') + '" placeholder="Lý do chênh lệch"></td></tr>';
  });
  setView(pageHead('Kiểm kê ' + s.code, (d.warehouse_name || '') + ' • ' + dOnly(s.plan_date), '<button class="btn" onclick="history.back()">← Quay lại</button>' +
    (rw('stocktakes') ? '<button class="btn" id="sk-saveqty">Lưu số đếm</button><button class="btn pri" id="sk-recon">Đối chiếu & cập nhật tồn</button>' : '')) +
    '<div class="card"><div class="card-h"><h3>Đếm thực tế</h3><div class="spacer"></div>' + badge('stocktake', s.status) + '</div><div class="card-b flush">' +
    tbl(['Thiết bị', 'Sổ sách', 'Thực tế', 'Lệch', 'Lý do / Ghi chú'], rows) + '</div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-b small muted">Đối chiếu sẽ tạo phiếu điều chỉnh cho các dòng lệch, ghi thẻ kho kèm lý do và lưu vào nhật ký.</div></div>');
  const collect = () => items.map(i => ({
    item_id: i.item_id,
    actual_qty: (() => { const el = $('#view [data-act-item="' + i.item_id + '"]'); return el && el.value !== '' ? N(el.value) : -1; })(),
    reason: (() => { const el = $('#view [data-reason-item="' + i.item_id + '"]'); return el ? el.value : ''; })()
  })).filter(x => x.actual_qty >= 0);
  const sv = $('#sk-saveqty');
  if (sv) sv.onclick = async () => {
    sv.disabled = true;
    try { await api('/stocktakes/' + id + '/save', { method: 'POST', body: { items: collect() } }); ok('Đã lưu số đếm'); route(); } catch (e) { errT(e); sv.disabled = false; }
  };
  const rc = $('#sk-recon');
  if (rc) rc.onclick = () => confirmBox('Đối chiếu & cập nhật tồn?', '<div class="small">Hệ thống sẽ ghi phiếu điều chỉnh cho mọi dòng lệch và đóng đợt kiểm kê này.</div>', 'Đối chiếu', async () => {
    await api('/stocktakes/' + id + '/save', { method: 'POST', body: { items: collect() } });
    await api('/stocktakes/' + id + '/reconcile', { method: 'POST' });
    ok('Đã đối chiếu'); route();
  });
}

/* ============================== moves ============================== */
PAGES.moves = async function () {
  setView(pageHead('Thẻ kho & biến động', 'Mọi thay đổi tồn kho đều có chứng từ và người thực hiện') +
    '<div id="mv-box"></div>');
  await entityBlock('stock_moves', $('#mv-box'), { size: 100 });
};

/* ============================== item history ============================== */
PAGES.itemhistory = async function (param) {
  if (!param) {
    setView(pageHead('Lịch sử từng máy', 'Chọn thiết bị để xem toàn bộ vòng đời: show, sửa chữa, người giữ, chi phí') +
      '<div class="card"><div class="card-h"><h3>Chọn thiết bị</h3></div><div class="card-b"><select class="inp" id="ih-sel"><option value="">— chọn thiết bị —</option>' + itemOptions() + '</select></div></div>');
    $('#ih-sel').onchange = e => { if (e.target.value) go('#/itemhistory/' + e.target.value); };
    return;
  }
  const d = await api('/items/' + param + '/history');
  const it = d.item;
  const moves = (d.moves || []).map(m => '<tr><td class="xs muted">' + h(dt(m.created_at)) + '</td><td>' + badge('move', m.mtype) + '</td>' +
    '<td class="r">' + num(m.qty) + '</td><td>' + h(m.ref_code || '—') + '</td><td class="small muted">' + h(m.note || '') + '</td></tr>');
  const shows = (d.shows || []).map(s => '<tr><td class="mono">' + h(s.code) + '</td><td>' + h(s.title) + '</td><td>' + h(dt(s.start_at)) + '</td>' +
    '<td class="r">' + num(s.qty) + '</td><td>' + h(s.owner || '—') + '</td><td>' + badge('show', s.status) + '</td></tr>');
  const reps = (d.repairs || []).map(r => '<tr><td class="mono">' + h(r.code) + '</td><td class="small">' + h((r.description || '').slice(0, 60)) + '</td>' +
    '<td>' + badge('repair', r.status) + '</td><td class="r">' + money(r.cost) + '</td><td class="xs muted">' + h(dt(r.created_at)) + '</td></tr>');
  const stock = (d.stock || []).map(s => '<div class="stat-line"><b style="flex:1">' + h(s.warehouse_name) + '</b>' +
    '<span class="badge green">' + num(s.qty_avail) + ' sẵn sàng</span><span class="badge violet">' + num(s.qty_out) + ' ngoài</span><span class="badge red">' + num(s.qty_broken) + ' hỏng</span></div>');
  setView(pageHead(it.name + ' · ' + (it.abbr || it.code), 'Lý lịch thiết bị — ' + (it.code || ''),
    '<button class="btn" onclick="history.back()">← Quay lại</button><button class="btn" onclick="window.print()">In lý lịch</button>') +
    '<div class="grid g-kpi">' +
    '<div class="kpi k-blue"><div class="stripe"></div><div class="lab">Số show đã dùng</div><div class="val">' + num(d.usage) + '</div></div>' +
    '<div class="kpi k-red"><div class="stripe"></div><div class="lab">Chi phí sửa chữa</div><div class="val">' + num(d.cost) + '</div><div class="hint">đồng</div></div>' +
    '<div class="kpi k-amber"><div class="stripe"></div><div class="lab">Lần báo hỏng</div><div class="val">' + (d.repairs || []).length + '</div></div>' +
    '<div class="kpi k-green"><div class="stripe"></div><div class="lab">Đơn vị tính</div><div class="val" style="font-size:20px">' + h(it.unit || 'cái') + '</div></div>' +
    '</div>' +
    '<div class="grid g-2e" style="margin-top:14px">' + card('Tồn theo kho', stock || '<div class="muted small">Chưa có tồn.</div>') +
    card('Thông tin', '<dl class="kv"><dt>Mã</dt><dd class="mono">' + h(it.code) + '</dd><dt>Tên</dt><dd>' + h(it.name) + '</dd><dt>Viết tắt</dt><dd>' + h(it.abbr || '—') + '</dd><dt>Loại</dt><dd>' + h(optLabelOf('items', 'kind', it.kind)) + '</dd><dt>Tồn tối thiểu</dt><dd>' + num(it.min_stock) + '</dd><dt>Ghi chú</dt><dd>' + h(it.note || '—') + '</dd></dl>') +
    '</div>' +
    '<div class="grid g-2" style="margin-top:14px">' + card('Các show đã đi', tbl(['Mã', 'Show', 'Ngày', 'SL', 'Phụ trách', 'Trạng thái'], shows)) +
    card('Lịch sử hỏng / sửa', tbl(['Mã', 'Lỗi', 'Trạng thái', 'Chi phí', 'Báo lúc'], reps)) + '</div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Thẻ kho</h3><span class="muted xs">' + (d.moves || []).length + '</span></div><div class="card-b flush">' +
    tbl(['Lúc', 'Loại', 'SL', 'Chứng từ', 'Ghi chú'], moves) + '</div></div>');
};
function optLabelOf(entName, fname, v) {
  const ent = entOf(entName);
  const f = ent && (ent.fields || []).find(x => x.name === fname);
  return f ? optLabel(f, v) : (v || '—');
}

/* ============================== alerts ============================== */
PAGES.alerts = async function () {
  const data = await api('/e/alerts?size=200');
  const rows = (data.rows || []).map(a => '<tr><td>' + (a.level === 'danger' ? '<span class="badge red">Gấp</span>' : a.level === 'warn' ? '<span class="badge amber">Cần xử lý</span>' : '<span class="badge blue">Tin</span>') + '</td>' +
    '<td><b>' + h(a.title) + '</b><div class="xs muted">' + h((a.body || '').split('\n')[0]) + '</div></td>' +
    '<td class="small muted">' + h(a.atype || '') + '</td><td>' + badge('alert', a.status) + '</td><td class="xs muted">' + h(dt(a.created_at)) + '</td>' +
    '<td class="r">' + (a.status === 'open' && rw('alerts') ? '<button class="btn xs" data-res="' + a.id + '">Đã xử lý</button>' : '') + '</td></tr>');
  const open = (data.rows || []).filter(a => a.status === 'open').length;
  setView(pageHead('Cảnh báo & thông báo', open + ' cảnh báo đang mở',
    '<button class="btn" id="al-scan">⟳ Quét lại</button>') +
    '<div class="card"><div class="card-h"><h3>Danh sách</h3><span class="muted xs">' + (data.rows || []).length + '</span><div class="spacer"></div>' +
    '<div class="search"><span class="ic">⌕</span><input class="inp" id="al-q" placeholder="Tìm cảnh báo…"></div></div><div class="card-b flush">' +
    tbl(['Mức', 'Cảnh báo', 'Loại', 'Trạng thái', 'Lúc', ''], rows) + '</div></div>');
  bindFilter($('#al-q'), $('#view'));
  $$('#view [data-res]').forEach(b => b.onclick = async () => {
    try { await api('/e/alerts/' + b.dataset.res, { method: 'PUT', body: { id: N(b.dataset.res), status: 'resolved' } }); ok('Đã xử lý'); route(); } catch (e) { errT(e); }
  });
  $('#al-scan').onclick = async e => {
    e.currentTarget.disabled = true;
    try { const r = await api('/alerts/scan', { method: 'POST' }); toast('Đã quét — ' + r.open + ' cảnh báo mở'); route(); } catch (er) { errT(er); }
  };
};

/* ============================== reports ============================== */
PAGES.reports = async function () {
  const [stock, repairs, purchases] = await Promise.all([api('/stock'), api('/repairs'), api('/purchases').catch(() => [])]);
  const low = stock.filter(s => N(s.qty_avail) < N(s.min_stock));
  const outRows = stock.filter(s => N(s.qty_out) > 0);
  const cards = [
    ['stock', 'Tồn kho hiện tại', 'Mã, tên, kho, tổng, khả dụng, đang show, hỏng, định mức', stock.length + ' dòng'],
    ['out', 'Thiết bị đang đi show', 'Ai giữ, ở đâu, bắt đầu – kết thúc, trạng thái', outRows.length + ' dòng có máy ngoài'],
    ['repairs', 'Máy hỏng / đang sửa', 'Mã, thiết bị, mô tả, trạng thái, kỹ thuật, chi phí', repairs.length + ' phiếu'],
    ['cost', 'Chi phí sửa chữa – mua sắm', 'Loại, mã, nội dung, số tiền, trạng thái, thời gian', repairs.filter(r => N(r.cost) > 0).length + purchases.length + ' dòng'],
    ['usage', 'Hiệu suất sử dụng thiết bị', 'Số show đã dùng, tổng SL, đang ngoài, hỏng, chi phí sửa', stock.length + ' thiết bị']
  ];
  setView(pageHead('Báo cáo', 'Xuất CSV mở được bằng Excel (UTF-8, có BOM)',
    '<button class="btn" onclick="window.print()">In trang</button>') +
    '<div class="grid g-3">' + cards.map(c => '<div class="card"><div class="card-h"><h3>' + h(c[1]) + '</h3></div><div class="card-b">' +
      '<div class="small muted">' + h(c[2]) + '</div><div class="sep"></div><div class="small"><b>' + h(c[3]) + '</b></div>' +
      '<div class="btn-row" style="margin-top:12px"><a class="btn sm pri" href="/api/reports/' + c[0] + '" download>⬇ Tải CSV</a></div></div></div>').join('') + '</div>' +
    '<div class="grid g-2e" style="margin-top:14px">' +
    card('Thiết bị dưới định mức', low.length ? '<div class="small">' + low.map(l => '<div class="stat-line"><b style="flex:1">' + h(l.item_name) + '</b><span class="xs muted">' + h(l.warehouse_name) + '</span><span class="badge red">' + num(l.qty_avail) + ' / ' + num(l.min_stock) + '</span></div>').join('') + '</div>' : '<div class="muted small">Tất cả đều trên định mức.</div>') +
    card('Máy đang ngoài kho', outRows.length ? '<div class="small">' + outRows.slice(0, 12).map(l => '<div class="stat-line"><b style="flex:1">' + h(l.item_name) + '</b><span class="xs muted">' + h(l.warehouse_name) + '</span><span class="badge violet">' + num(l.qty_out) + '</span></div>').join('') + '</div>' : '<div class="muted small">Không có máy nào đang ngoài.</div>') +
    '</div>');
};

/* ============================== QR generate & scan ============================== */
function showItemQR(item) {
  const payload = 'G7:ITEM:' + (item.code || item.id);
  const qrUrl = '/api/qr?text=' + encodeURIComponent(payload);
  const m = modal({
    title: 'Mã QR sản phẩm · ' + (item.code || '#' + item.id),
    body: '<div class="qr-card">' +
      '<div style="font-weight:800;font-size:16px">' + h(item.name) + '</div>' +
      '<div class="mono small muted">Mã: ' + h(item.code || item.id) + (item.abbr ? ' · ' + h(item.abbr) : '') + '</div>' +
      '<img id="qr-img-el" src="' + qrUrl + '" alt="QR Code">' +
      '<div class="xs muted">Quét bằng camera trong app G7 để tra cứu tồn kho &amp; lịch sử thiết bị ngay lập tức.</div>' +
      '</div>',
    foot: '<a class="btn" href="' + qrUrl + '" download="QR-' + h(item.code || item.id) + '.png">⬇ Tải ảnh QR</a>' +
      '<button class="btn" id="qr-print">🖨 In nhãn</button>' +
      '<button class="btn pri" data-x>Đóng</button>'
  });
  $('#qr-print', m.root).onclick = () => window.print();
}

function openQRScanner() {
  let stream = null;
  let scanning = false;
  const m = modal({
    title: 'Quét mã QR thiết bị / sản phẩm',
    body: '<div id="qr-cam-wrap" style="margin-bottom:12px"><video id="qr-video" class="qr-video" playsinline muted></video>' +
      '<div id="qr-status" class="xs muted" style="margin-top:6px;text-align:center">Đang mở camera…</div></div>' +
      '<div class="sep"></div>' +
      '<label class="f">Hoặc nhập tay mã thiết bị / mã QR</label>' +
      '<div class="btn-row"><input class="inp" id="qr-manual" placeholder="Ví dụ: VT-001 hoặc G7:ITEM:VT-001" style="flex:1">' +
      '<button class="btn pri" id="qr-manual-go">Tra cứu</button></div>' +
      '<div id="qr-result" style="margin-top:12px"></div>',
    foot: '<button class="btn" data-x>Đóng</button>'
  });
  const stopCam = () => {
    scanning = false;
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
  };
  const origClose = m.close;
  m.close = () => { stopCam(); origClose(); };
  m.root.addEventListener('click', e => { if (e.target === m.root || e.target.closest('[data-x]')) stopCam(); });

  const lookupCode = async raw => {
    const code = String(raw || '').trim();
    if (!code) return;
    $('#qr-result', m.root).innerHTML = '<div class="muted small">Đang tra cứu…</div>';
    try {
      const res = await api('/qr/lookup/' + encodeURIComponent(code));
      const it = res.item;
      const stHtml = (res.stock || []).length
        ? res.stock.map(s => '<div class="stat-line"><b style="flex:1">' + h(s.warehouse_name || 'Kho') + '</b><span>Khả dụng: <b>' + num(s.qty_avail) + '</b> / ' + num(s.qty_total) + '</span></div>').join('')
        : '<div class="xs muted">Chưa có tồn kho tại các kho.</div>';
      $('#qr-result', m.root).innerHTML = '<div class="card"><div class="card-b">' +
        '<div style="font-weight:800;font-size:15px">' + h(it.name) + '</div>' +
        '<div class="xs muted mono" style="margin-bottom:8px">Mã: ' + h(it.code) + ' · Đơn vị: ' + h(it.unit || 'cái') + '</div>' +
        stHtml +
        '<div class="btn-row" style="margin-top:10px">' +
        (canView('itemhistory') ? '<button class="btn sm pri" id="qr-go-hist">Xem lịch sử máy</button>' : '') +
        '<button class="btn sm" id="qr-show-label">Hiện mã QR</button></div></div></div>';
      if ($('#qr-go-hist', m.root)) $('#qr-go-hist', m.root).onclick = () => { stopCam(); origClose(); location.hash = '#/itemhistory/' + it.id; };
      $('#qr-show-label', m.root).onclick = () => { stopCam(); origClose(); showItemQR(it); };
      stopCam();
    } catch (e) {
      $('#qr-result', m.root).innerHTML = '<div class="badge red">' + h(e.message) + '</div>';
    }
  };
  $('#qr-manual-go', m.root).onclick = () => lookupCode($('#qr-manual', m.root).value);
  $('#qr-manual', m.root).onkeydown = e => { if (e.key === 'Enter') lookupCode($('#qr-manual', m.root).value); };

  const statusEl = $('#qr-status', m.root);
  const video = $('#qr-video', m.root);
  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(s => {
      stream = s;
      video.srcObject = s;
      video.play();
      if ('BarcodeDetector' in window) {
        const det = new BarcodeDetector({ formats: ['qr_code'] });
        scanning = true;
        statusEl.textContent = 'Đưa camera vào mã QR sản phẩm…';
        const tick = async () => {
          if (!scanning) return;
          try {
            const codes = await det.detect(video);
            if (codes.length && codes[0].rawValue) {
              statusEl.textContent = 'Đã quét: ' + codes[0].rawValue;
              await lookupCode(codes[0].rawValue);
              return;
            }
          } catch (err) {}
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      } else {
        statusEl.textContent = 'Trình duyệt này chưa hỗ trợ quét trực tiếp. Bạn có thể nhập mã bên dưới hoặc dùng app Camera của điện thoại.';
      }
    }).catch(() => {
      statusEl.textContent = 'Không mở được camera (cần HTTPS). Vui lòng nhập mã thiết bị bên dưới.';
    });
  } else {
    statusEl.textContent = 'Thiết bị không hỗ trợ camera. Vui lòng nhập mã thiết bị bên dưới.';
  }
}

/* ============================== users / audit ============================== */
function userFormModal(userRow, done) {
  const isNew = !userRow;
  const u = userRow || { role: 'staff', active: 1, duration_days: 30, auto_lock: 1 };
  const roles = (S.roles || [
    { key: 'director', label: 'Giám đốc' },
    { key: 'accountant', label: 'Kế toán' },
    { key: 'warehouse', label: 'Thủ kho' },
    { key: 'technician', label: 'Kỹ thuật' },
    { key: 'staff', label: 'Nhân viên' }
  ]);
  const m = modal({
    title: isNew ? 'Tạo tài khoản người dùng mới' : 'Cập nhật tài khoản · ' + u.username,
    body: '<div class="form-grid">' +
      '<div><label class="f">Tên đăng nhập *</label><input class="inp" id="uf-user" value="' + h(u.username || '') + '" ' + (isNew ? '' : 'disabled') + '></div>' +
      '<div><label class="f">Họ và tên *</label><input class="inp" id="uf-name" value="' + h(u.full_name || '') + '"></div>' +
      '<div><label class="f">Vai trò phân quyền</label><select class="inp" id="uf-role">' +
        roles.map(r => '<option value="' + h(r.key || r.v) + '"' + ((r.key || r.v) === u.role ? ' selected' : '') + '>' + h(r.label || r.l) + '</option>').join('') +
      '</select></div>' +
      '<div><label class="f">Số điện thoại</label><input class="inp" id="uf-phone" value="' + h(u.phone || '') + '"></div>' +
      '<div class="full"><label class="f">' + (isNew ? 'Mật khẩu * (tối thiểu 6 ký tự)' : 'Mật khẩu mới (để trống nếu không đổi)') + '</label><input class="inp" type="password" id="uf-pin" autocomplete="new-password" placeholder="••••••"></div>' +
      '<div><label class="f">Thời hạn sử dụng (ngày, 0 = vĩnh viễn)</label><input class="inp" type="number" min="0" id="uf-days" value="' + N(u.duration_days) + '"></div>' +
      '<div style="display:flex;align-items:flex-end;padding-bottom:8px"><label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="uf-auto"' + (u.auto_lock !== 0 ? ' checked' : '') + '> Tự động khóa khi hết hạn</label></div>' +
      '<div class="full"><label class="small" style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="uf-act"' + (u.active !== 0 ? ' checked' : '') + '> Đang hoạt động (mở khóa)</label></div>' +
      '</div>',
    foot: (isNew || u.id === uid() ? '' : '<button class="btn dan" id="uf-del">Xoá</button><div class="spacer" style="flex:1"></div>') +
      '<button class="btn" data-x>Đóng</button><button class="btn pri" id="uf-save">Lưu tài khoản</button>'
  });
  $('#uf-save', m.root).onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const body = {
      username: $('#uf-user', m.root).value.trim(),
      full_name: $('#uf-name', m.root).value.trim(),
      role: $('#uf-role', m.root).value,
      phone: $('#uf-phone', m.root).value.trim(),
      pin: $('#uf-pin', m.root).value,
      duration_days: N($('#uf-days', m.root).value),
      auto_lock: $('#uf-auto', m.root).checked ? 1 : 0,
      active: $('#uf-act', m.root).checked ? 1 : 0
    };
    if (!isNew) body.id = u.id;
    try {
      await api('/e/users' + (isNew ? '' : '/' + u.id), { method: isNew ? 'POST' : 'PUT', body });
      m.close(); ok(isNew ? 'Đã tạo tài khoản' : 'Đã cập nhật tài khoản');
      if (done) done();
    } catch (err) { errT(err); b.disabled = false; }
  };
  const del = $('#uf-del', m.root);
  if (del) del.onclick = () => confirmBox('Xoá tài khoản?', '<div class="small">Tài khoản <b>' + h(u.username) + '</b> sẽ bị xoá vĩnh viễn.</div>', 'Xoá', async () => {
    await api('/e/users/' + u.id, { method: 'DELETE' }); m.close(); ok('Đã xoá tài khoản'); if (done) done();
  }, 'dan');
}

PAGES.users = async function () {
  const canW = rw('users');
  const data = await api('/e/users?size=200');
  const rows = (data.rows || []).map(u => {
    const isDir = u.role === 'director';
    const rem = u.remaining_seconds;
    let cdHtml = '<span class="cd-badge inf">Vĩnh viễn</span>';
    if (!isDir && u.expires_at) {
      const cls = rem <= 0 ? 'exp' : rem < 86400 * 3 ? 'warn' : 'ok';
      cdHtml = '<span class="cd-badge ' + cls + '" data-exp="' + h(u.expires_at) + '">' + fmtCountdown(rem) + '</span>';
    }
    const statusBadge = u.active
      ? '<span class="badge green">Đang mở</span>'
      : '<span class="badge red">' + (u.locked_reason === 'expired' ? 'Hết hạn (tự khóa)' : 'Đang khóa') + '</span>';
    const acts = canW && u.id !== uid()
      ? '<div class="btn-row">' +
        '<button class="btn xs" data-edit="' + u.id + '">Sửa</button>' +
        (!isDir ? '<button class="btn xs pri" data-ext="' + u.id + '">+Gia hạn</button>' : '') +
        '<button class="btn xs ' + (u.active ? 'dan' : 'grn') + '" data-lock="' + u.id + '">' + (u.active ? 'Khóa' : 'Mở') + '</button>' +
        '</div>'
      : (canW ? '<button class="btn xs" data-edit="' + u.id + '">Sửa</button>' : '—');
    return '<tr>' +
      '<td><b>' + h(u.full_name || u.username) + '</b><div class="xs muted mono">' + h(u.username) + (u.phone ? ' · ' + h(u.phone) : '') + '</div></td>' +
      '<td><span class="badge blue">' + h(roleLabel(u.role)) + '</span></td>' +
      '<td>' + statusBadge + '</td>' +
      '<td>' + cdHtml + (u.expires_at ? '<div class="xs muted">Hết hạn: ' + h(dt(u.expires_at)) + '</div>' : '') + '</td>' +
      '<td class="xs muted">' + (u.last_login_at ? h(dt(u.last_login_at)) : 'Chưa đăng nhập') + '</td>' +
      '<td>' + acts + '</td></tr>';
  });

  setView(
    pageHead('Người dùng & phân quyền', 'Tạo tài khoản đa thiết bị, đặt số ngày sử dụng, đếm ngược & tự động khóa/mở',
      canW ? '<button class="btn pri" id="us-add">+ Tạo tài khoản</button>' : '') +
    '<div class="card"><div class="card-h"><h3>Danh sách tài khoản (' + (data.total || 0) + ')</h3></div>' +
    '<div class="card-b flush">' + tbl(['Tài khoản', 'Vai trò', 'Trạng thái', 'Đếm ngược hạn', 'Đăng nhập gần nhất', 'Thao tác'], rows) + '</div></div>'
  );
  if ($('#us-add')) $('#us-add').onclick = () => userFormModal(null, () => PAGES.users());
  $$('[data-edit]').forEach(b => b.onclick = () => {
    const u = (data.rows || []).find(x => String(x.id) === b.dataset.edit);
    if (u) userFormModal(u, () => PAGES.users());
  });
  $$('[data-lock]').forEach(b => b.onclick = async () => {
    try {
      const r = await api('/users/' + b.dataset.lock + '/toggle-lock', { method: 'POST', body: {} });
      ok(r.active ? 'Đã mở khóa tài khoản' : 'Đã khóa tài khoản');
      PAGES.users();
    } catch (e) { errT(e); }
  });
  $$('[data-ext]').forEach(b => b.onclick = () => {
    const u = (data.rows || []).find(x => String(x.id) === b.dataset.ext);
    if (!u) return;
    const m = modal({
      title: 'Gia hạn tài khoản · ' + u.username,
      body: '<p class="small muted">Chọn nhanh số ngày gia hạn (hệ thống sẽ tự động mở khóa nếu đang bị khóa do hết hạn):</p>' +
        '<div class="btn-row" style="margin-bottom:12px">' +
        '<button class="btn sm" data-d="7">+7 ngày</button>' +
        '<button class="btn sm" data-d="30">+30 ngày</button>' +
        '<button class="btn sm" data-d="90">+90 ngày</button>' +
        '<button class="btn sm" data-d="0">Vĩnh viễn</button></div>' +
        '<label class="f">Hoặc nhập số ngày tùy chỉnh</label><input class="inp" type="number" min="1" id="ext-custom" value="30">',
      foot: '<button class="btn" data-x>Đóng</button><button class="btn pri" id="ext-go">Gia hạn</button>'
    });
    const doExt = async days => {
      try { await api('/users/' + u.id + '/extend', { method: 'POST', body: { days } }); m.close(); ok('Đã gia hạn thành công'); PAGES.users(); } catch (e) { errT(e); }
    };
    $$('[data-d]', m.root).forEach(x => x.onclick = () => doExt(N(x.dataset.d)));
    $('#ext-go', m.root).onclick = () => doExt(N($('#ext-custom', m.root).value));
  });
};

PAGES.audit = async function () {
  setView(pageHead('Nhật ký hoạt động', 'Ai lấy – giao – nhận – trả – khóa/mở – sửa dữ liệu (không sửa/xoá được)') +
    '<div id="au-box"></div>');
  await entityBlock('audit', $('#au-box'), { size: 100 });
};

/* ============================== settings ============================== */
PAGES.settings = async function () {
  const st = await api('/settings').catch(() => ({}));
  S.settings = st || {};
  const keys = [
    ['company_name', 'Tên công ty', 'Công ty TNHH Hiệu ứng Công nghệ Việt Giang'],
    ['company_short', 'Tên viết tắt', 'Việt Giang'],
    ['company_addr', 'Địa chỉ', ''],
    ['company_phone', 'Điện thoại', ''],
    ['email', 'Email', ''],
    ['tax_code', 'Mã số thuế', ''],
    ['website', 'Website', ''],
    ['currency', 'Tiền tệ', 'VND'],
    ['stocktake_cycle_days', 'Chu kỳ kiểm kê (ngày)', '90'],
    ['show_lead_hours', 'Báo trước giờ show (giờ)', '24'],
    ['bank_name', 'Ngân hàng', ''],
    ['bank_acc', 'Số tài khoản', ''],
    ['bank_owner', 'Chủ tài khoản', ''],
    ['footer_note', 'Ghi chú in phiếu', 'Phiếu chỉ có giá trị trong ngày']
  ];
  setView(pageHead('Cài đặt hệ thống', 'Thông tin công ty, quy ước, sao lưu & phục hồi') +
    '<div class="grid g-2"><div class="card"><div class="card-h"><h3>Thông tin công ty</h3></div><div class="card-b">' +
    '<div class="form-grid">' + keys.map(k => '<div' + (k[0] === 'address' || k[0] === 'footer_note' ? ' class="full"' : '') + '><label class="f">' + h(k[1]) + '</label>' +
      '<input class="inp" id="st-' + k[0] + '" value="' + h(st[k[0]] || '') + '" placeholder="' + h(k[2]) + '"></div>').join('') + '</div>' +
    '<div class="btn-row" style="margin-top:14px"><button class="btn pri" id="st-save">Lưu cài đặt</button></div></div></div>' +
    '<div><div class="card"><div class="card-h"><h3>Sao lưu & phục hồi</h3></div><div class="card-b">' +
    '<div class="small muted">Dữ liệu nằm trong 1 file SQLite duy nhất trên máy chạy (thư mục <span class="mono">data/</span>). Sao lưu định kỳ để an toàn.</div>' +
    '<div class="btn-row" style="margin-top:12px"><a class="btn" href="/api/backup">⬇ Tải bản sao lưu (.db)</a>' +
    '<button class="btn" id="st-restore">⬆ Phục hồi từ file</button></div>' +
    '<input type="file" id="st-file" accept=".db,.sqlite,.sqlite3" style="display:none">' +
    '<div class="sep"></div><div class="small"><b>Xoá dữ liệu demo</b><div class="muted" style="margin:4px 0 8px">Xoá toàn bộ show, phiếu, thiết bị demo — giữ lại tài khoản và danh mục kho. Dùng khi bắt đầu nhập dữ liệu thật.</div>' +
    '<button class="btn dan sm" id="st-clear">Xoá dữ liệu demo</button></div></div></div>' +
    '<div class="card" style="margin-top:14px"><div class="card-h"><h3>Quy ước</h3></div><div class="card-b small muted">' +
    'Mã chứng từ: <span class="mono">SH</span> show · <span class="mono">PX</span> phiếu xuất · <span class="mono">BG</span> bàn giao · <span class="mono">PT</span> phiếu trả · <span class="mono">SC</span> sửa chữa · <span class="mono">MS</span> mua sắm · <span class="mono">KK</span> kiểm kê.</div></div>' +
    '</div></div>');
  $('#st-save').onclick = async e => {
    const b = e.currentTarget; b.disabled = true;
    const body = {};
    keys.forEach(k => { body[k[0]] = $('#st-' + k[0]).value; });
    try { await api('/settings', { method: 'PUT', body }); ok('Đã lưu cài đặt'); refreshAlertCount(); } catch (err) { errT(err); } finally { b.disabled = false; }
  };
  $('#st-restore').onclick = () => $('#st-file').click();
  $('#st-file').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (!confirm('Phục hồi sẽ thay thế toàn bộ dữ liệu hiện tại bằng file sao lưu. Tiếp tục?')) return;
    try {
      const res = await fetch('/api/restore', { method: 'POST', body: f, headers: { 'Content-Type': 'application/octet-stream' }, credentials: 'same-origin' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Phục hồi thất bại');
      ok('Đã phục hồi dữ liệu'); location.reload();
    } catch (err) { errT(err); }
  };
  $('#st-clear').onclick = () => confirmBox('Xoá dữ liệu demo?', '<div class="small">Toàn bộ show, phiếu xuất, bàn giao, trả, sửa chữa, mua sắm, kiểm kê và cảnh báo sẽ bị xoá. Tài khoản, kho và danh mục thiết bị được giữ lại.</div>', 'Xoá dữ liệu', async () => {
    await api('/admin/clear-demo', { method: 'POST' }); ok('Đã xoá dữ liệu demo'); route();
  }, 'dan');
};

/* ============================== guide ============================== */
PAGES.guide = async function () {
  const steps = [
    ['Nhập danh mục', 'Khai báo thiết bị/vật tư, nhóm, đơn vị tính, định mức tồn tối thiểu và từ điển viết tắt.'],
    ['Khai báo kho', 'Tạo kho/địa điểm, gán thủ kho, đặt ngưỡng cảnh báo cho từng kho.'],
    ['Tạo show', 'Nhập khách hàng, địa điểm, người phụ trách, thời gian bắt đầu/kết thúc.'],
    ['Thêm thiết bị cho show', 'Chọn thiết bị + số lượng cần; hệ thống giữ chỗ theo khoảng thời gian.'],
    ['Kiểm tra đủ – thiếu', 'Hệ thống đối chiếu tồn khả dụng với lượng đã giữ chỗ cho show trùng lịch. Thiếu thì tạo cảnh báo.'],
    ['Lập phiếu xuất → duyệt', 'Kho duyệt, kỹ thuật duyệt, kho xuất → tự tạo biên bản bàn giao.'],
    ['Trả đồ', 'Lập phiếu trả, ghi tình trạng; kho xác nhận cộng tồn; máy hỏng sang nhóm sửa chữa.'],
    ['Kiểm kê định kỳ', 'Tạo đợt kiểm kê theo kho, nhập số thực tế, đối chiếu và ghi phiếu điều chỉnh.']
  ];
  const roles = [
    ['Giám đốc', 'Xem toàn bộ, duyệt mua, duyệt phiếu, cài đặt hệ thống, sao lưu.'],
    ['Kế toán', 'Lịch show, kiểm tra thiếu, xử lý mua sắm, chi phí, cảnh báo.'],
    ['Thủ kho', 'Duyệt & xuất phiếu, bàn giao, nhận trả, kiểm kê, nhập kho.'],
    ['Kỹ thuật', 'Báo hỏng, tiếp nhận sửa, duyệt kỹ thuật, kiểm nhận hàng.'],
    ['Nhân viên', 'Xem lịch show, giữ/trả thiết bị, báo hỏng.']
  ];
  setView(pageHead('Hướng dẫn sử dụng', 'Quy trình chuẩn 8 bước & phân quyền') +
    '<div class="grid g-2"><div class="card"><div class="card-h"><h3>Quy trình chuẩn</h3></div><div class="card-b">' +
    steps.map((s, i) => '<div class="stat-line"><span class="badge blue">' + (i + 1) + '</span><div style="flex:1"><b>' + h(s[0]) + '</b><div class="xs muted">' + h(s[1]) + '</div></div></div>').join('') +
    '</div></div><div><div class="card"><div class="card-h"><h3>Phân quyền</h3></div><div class="card-b">' +
    roles.map(r => '<div class="stat-line"><b style="width:88px">' + h(r[0]) + '</b><div class="small muted" style="flex:1">' + h(r[1]) + '</div></div>').join('') +
    '</div></div><div class="card" style="margin-top:14px"><div class="card-h"><h3>Câu hỏi thường gặp</h3></div><div class="card-b small">' +
    '<p><b>Show bị thiếu máy thì làm gì?</b><br>Vào show → Kiểm tra đủ/thiếu. Hệ thống chỉ rõ thiếu mấy cái. Chọn: đổi lịch, đổi thiết bị tương đương, chuyển kho, hoặc thuê ngoài.</p>' +
    '<p><b>Máy đang đi show thì có bị tính vào tồn khả dụng không?</b><br>Không. Máy ở trạng thái "đang ngoài" bị loại khỏi khả dụng cho đến khi phiếu trả được xác nhận.</p>' +
    '<p><b>Có dùng nhiều máy tính trong LAN được không?</b><br>Được. Chạy phần mềm trên 1 máy, các máy khác mở trình duyệt tới địa chỉ IP của máy đó (xem màn hình console khi khởi động).</p>' +
    '</div></div></div></div>');
};

/* ============================== functions (132) ============================== */
PAGES.functions = async function () {
  let n = 0;
  const blocks = S.modules.map(m => {
    const items = (m.functions || []).map(f => { n++; return '<li><b>' + n + '.</b> ' + h(f) + '</li>'; }).join('');
    return '<div class="fn-block"><h4>' + h(m.icon || '•') + ' ' + h(m.label) + ' <span class="xs muted" style="font-weight:400">· ' + (m.functions || []).length + ' chức năng</span></h4><ol>' + items + '</ol></div>';
  });
  setView(pageHead('Khung chức năng', n + ' chức năng / ' + S.modules.length + ' phân hệ', '<button class="btn" onclick="window.print()">In khung</button>') +
    '<div class="card" style="margin-bottom:14px"><div class="card-b small muted">Khung chức năng đầy đủ theo tài liệu yêu cầu. Các mục đã có trong bản này được dựng thành màn hình tương ứng; phần mở rộng (QR, Zalo/Telegram, ERP) nằm trong <a href="#/integrations">Tích hợp & mở rộng</a>.</div></div>' +
    '<div class="fn-grid">' + blocks.join('') + '</div>');
};

/* ============================== integrations ============================== */
PAGES.integrations = async function () {
  setView(pageHead('Tích hợp & mở rộng', 'CSV, API JSON, QR, nhiều máy trong LAN') +
    '<div class="grid g-2e">' +
    card('Xuất dữ liệu', '<div class="small muted">Tải CSV (UTF-8, mở được bằng Excel):</div><div class="btn-row" style="margin-top:10px">' +
      ['stock', 'out', 'repairs', 'cost', 'usage'].map(k => '<a class="btn sm" href="/api/reports/' + k + '" download>' + k + '.csv</a>').join('') + '</div>' +
      '<div class="sep"></div><div class="small muted">Sao lưu toàn bộ dữ liệu: <a href="/api/backup">tải file .db</a> trong Cài đặt.</div>') +
    card('API JSON', '<div class="small muted">Mọi màn hình đều dùng API JSON nội bộ, có thể dùng để tích hợp:</div>' +
      '<pre class="mono small" style="background:#f7f9fd;padding:10px;border-radius:9px;overflow:auto">GET  /api/dashboard\nGET  /api/shows\nGET  /api/shows/{id}\nPOST /api/shows/{id}/check\nGET  /api/stock?warehouse_id=1\nGET  /api/repairs\nGET  /api/lookups\nGET  /api/reports/stock  (CSV)</pre>' +
      '<div class="small muted">Đăng nhập bằng cookie phiên; gọi sau khi đăng nhập trên cùng trình duyệt.</div>') +
    card('Mã QR thiết bị / phiếu', '<div class="small muted">Mã phiếu và mã thiết bị có thể in kèm QR để quét nhanh khi giao nhận:</div>' +
      '<div class="btn-row" style="margin-top:10px"><input class="inp" id="qr-txt" placeholder="Nhập mã phiếu / mã thiết bị" style="max-width:240px"><button class="btn sm pri" id="qr-go">Tạo QR</button></div>' +
      '<div id="qr-out" style="margin-top:12px"></div>') +
    card('Nhiều máy trong LAN', '<div class="small muted">Chạy 1 lần trên máy chủ (PC của công ty). Các máy khác trong cùng mạng LAN mở trình duyệt tới <span class="mono">http://IP-máy-chủ:8080</span>. Không cần cài gì thêm, không cần internet.</div>' +
      '<div class="sep"></div><div class="small muted">Dữ liệu nằm trong file <span class="mono">data/g7.db</span> cạnh file chạy — copy file này là mang theo được toàn bộ dữ liệu.</div>') +
    '</div>');
  $('#qr-go').onclick = () => {
    const v = $('#qr-txt').value.trim();
    if (!v) return;
    const img = document.createElement('img');
    img.src = '/api/qr?text=' + encodeURIComponent(v);
    img.style.maxWidth = '150px'; img.style.background = '#fff'; img.style.padding = '8px'; img.style.borderRadius = '10px';
    img.onerror = () => { $('#qr-out').innerHTML = '<div class="small muted">Chưa bật dịch vụ QR trên máy chủ này.</div>'; };
    $('#qr-out').innerHTML = ''; $('#qr-out').appendChild(img);
  };
};

/* ============================== boot ============================== */
async function boot() {
  const meta = await api('/meta');
  S.user = meta.user; S.perms = meta.perms || {}; S.modules = meta.modules || [];
  const ents = meta.entities || [];
  S.dict = Array.isArray(ents) ? Object.fromEntries(ents.map(e => [e.name, e])) : ents;
  S.roles = meta.roles || [];
  const look = await api('/lookups').catch(() => null);
  if (look) { S.look = Object.assign(S.look, look); if (look.settings) S.settings = look.settings; }
  shell();
  if (!location.hash || location.hash === '#/') location.hash = '#/dashboard';
  await route();
}
window.addEventListener('hashchange', route);
document.addEventListener('DOMContentLoaded', async () => {
  try {
    const st = await fetch('/api/setup-status', { cache: 'no-store' }).then(r => r.json()).catch(() => ({ needs_setup: false }));
    if (st && st.needs_setup) { bootSetup(); return; }
    await boot();
  } catch (e) { bootLogin(); }
});
