'use strict';

/* ============================================================================
   Young Blood CoC — frontend SPA
   - Vanilla JS, no frameworks, no build.
   - Talks to the backend at API_BASE with a Bearer token.
   ========================================================================== */

// ─────────────────────────────────────────────────────────────────────────────
//  CONFIG — set this to your backend URL before deploying.
// ─────────────────────────────────────────────────────────────────────────────
const API_BASE = 'https://young-bloods.apps.bot-hosting.cloud';

// ─────────────────────────────────────────────────────────────────────────────
//  STATE
// ─────────────────────────────────────────────────────────────────────────────
const state = {
  token: null,
  user: null,
  mainClanTag: '#2CUQU8PLL',
  linked: [],
  pendingLink: null,
  deniedLink: null,
  announcements: [],
  unseen: 0,
  adminToken: null,
  adminUser: null,
};

// ─────────────────────────────────────────────────────────────────────────────
//  STORAGE (safe wrapper — Safari private mode throws on localStorage)
// ─────────────────────────────────────────────────────────────────────────────
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// ─────────────────────────────────────────────────────────────────────────────
//  DOM HELPERS
// ─────────────────────────────────────────────────────────────────────────────
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const el = (tag, attrs = {}, ...children) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v; // ONLY use with pre-escaped content
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return n;
};

// WHAT: escape user/API-controlled text for safe HTML insertion
// WHY: prevent XSS from CoC API names, Discord usernames, etc.
// ABUSE: HTML injection — defence: escape &, <, >, ", '
// FAILS: returns '' for non-strings
function esc(s) {
  if (s == null) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// WHAT: format a number with thousands separators
// WHY: readability for trophies, points, donations
// ABUSE: none
// FAILS: returns '0' for invalid input
function fmtNum(n) {
  if (n == null || Number.isNaN(Number(n))) return '0';
  return Number(n).toLocaleString('en-US');
}

// WHAT: format a relative time string
// WHY: '2m ago', '3h ago' for events
// ABUSE: none
// FAILS: returns '' on invalid input
function timeAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

// WHAT: format a date as YYYY-MM-DD HH:mm
// WHY: consistent display
// ABUSE: none
// FAILS: returns '' for invalid input
function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// WHAT: format remaining time (for link code countdown)
// WHY: MM:SS display
// ABUSE: none
// FAILS: returns '00:00' for expired
function fmtCountdown(ms) {
  if (ms <= 0) return '00:00';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}`;
}

// ─────────────────────────────────────────────────────────────────────────────
//  API CLIENT
// ─────────────────────────────────────────────────────────────────────────────

// WHAT: fetch wrapper with timeout, retry, and Bearer auth
// WHY: every API call must handle errors gracefully
// ABUSE: none
// FAILS: throws with a user-facing message
async function api(path, opts = {}) {
  const url = API_BASE + path;
  const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  if (state.adminToken && opts.admin) headers.Authorization = `Bearer ${state.adminToken}`;

  const method = opts.method || 'GET';
  const body = opts.body ? JSON.stringify(opts.body) : undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeout || 12000);

  try {
    const res = await fetch(url, { method, headers, body, signal: controller.signal });
    clearTimeout(timer);
    let data = null;
    try { data = await res.json(); } catch { data = null; }
    if (!res.ok) {
      const msg = data?.error || `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data?.data;
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') throw new Error('Request timed out. Please try again.');
    throw err;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  AUTH FLOW
// ─────────────────────────────────────────────────────────────────────────────

// WHAT: start Discord OAuth2
// WHY: redirect to backend, which redirects to Discord
// ABUSE: CSRF — defence: backend uses state cookie
// FAILS: shows toast on failure
function startDiscordLogin() {
  window.location.href = `${API_BASE}/api/auth/discord`;
}

// WHAT: handle #auth_code=<code> from the OAuth callback
// WHY: exchange one-time code for a long-lived session token
// ABUSE: code theft — defence: one-time code with 60s TTL
// FAILS: clears hash and shows error toast
async function handleAuthCode(code) {
  try {
    const data = await api('/api/auth/exchange', { method: 'POST', body: { code } });
    state.token = data.token;
    state.user = data.user;
    store.set('yb_token', data.token);
    history.replaceState(null, '', window.location.pathname);
    await refreshSession();
    toast('Signed in successfully.');
  } catch (err) {
    history.replaceState(null, '', window.location.pathname);
    toast(err.message, 'error');
  }
}

// WHAT: restore session from localStorage and refresh user
// WHY: keep user logged in across reloads
// ABUSE: token theft — defence: short-ish expiry, revocation
// FAILS: clears stale token
async function refreshSession() {
  if (!state.token) return;
  try {
    const user = await api('/api/auth/me');
    state.user = user;
    await refreshLinkStatus();
    await refreshAnnouncements();
    renderSidebarUser();
  } catch {
    state.token = null;
    state.user = null;
    store.del('yb_token');
    renderSidebarUser();
  }
}

// WHAT: logout — revoke server-side session and clear local state
// WHY: prevent stolen-token reuse
// ABUSE: none
// FAILS: clears local state even if server call fails
async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  state.token = null;
  state.user = null;
  state.adminToken = null;
  state.adminUser = null;
  store.del('yb_token');
  renderSidebarUser();
  navigate('/overview');
}

// ─────────────────────────────────────────────────────────────────────────────
//  SIDEBAR USER CARD
// ─────────────────────────────────────────────────────────────────────────────
function renderSidebarUser() {
  const card = $('#userCard');
  const avatar = $('#userAvatar');
  const name = $('#userName');
  const sub = $('#userSub');
  const loginBtn = $('#loginBtn');

  if (state.user) {
    const display = state.user.globalName || state.user.username || 'User';
    name.textContent = display;
    sub.textContent = state.linked.length
      ? `Linked · ${state.linked[0].playerName || state.linked[0].playerTag}`
      : state.pendingLink
        ? `Pending · ${state.pendingLink.playerName || state.pendingLink.playerTag}`
        : 'Not linked';
    if (state.user.avatar) {
      avatar.innerHTML = '';
      const img = el('img', { src: `https://cdn.discordapp.com/avatars/${state.user.discordId}/${state.user.avatar}.png?size=64`, alt: '' });
      img.onerror = () => { avatar.textContent = (display[0] || '?').toUpperCase(); };
      avatar.appendChild(img);
    } else {
      avatar.textContent = (display[0] || '?').toUpperCase();
    }
    loginBtn.textContent = 'Logout';
    loginBtn.onclick = logout;
    card.onclick = () => navigate('/overview');
  } else {
    name.textContent = 'Guest';
    sub.textContent = 'Not signed in';
    avatar.textContent = '?';
    avatar.innerHTML = '?';
    loginBtn.textContent = 'Login with Discord';
    loginBtn.onclick = startDiscordLogin;
    card.onclick = null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  LINK STATUS
// ─────────────────────────────────────────────────────────────────────────────
async function refreshLinkStatus() {
  if (!state.token) return;
  try {
    const data = await api('/api/link/status');
    state.linked = data.linked || [];
    state.pendingLink = data.pending || null;
    state.deniedLink = data.denied || null;
    state.mainClanTag = data.mainClanTag || state.mainClanTag;
  } catch { /* ignore */ }
}

// ─────────────────────────────────────────────────────────────────────────────
//  ANNOUNCEMENTS
// ─────────────────────────────────────────────────────────────────────────────
async function refreshAnnouncements() {
  try {
    const data = await api('/api/announcements');
    state.announcements = data.announcements || [];
    state.unseen = data.unseen || 0;
    const dot = $('#bellDot');
    if (state.unseen > 0) dot.classList.remove('hidden');
    else dot.classList.add('hidden');
  } catch { /* ignore */ }
}

// ─────────────────────────────────────────────────────────────────────────────
//  TOASTS + MODALS
// ─────────────────────────────────────────────────────────────────────────────
let toastTimer = null;
function toast(msg, type = 'info') {
  let host = $('#toastHost');
  if (!host) {
    host = el('div', { id: 'toastHost', style: 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:200;display:flex;flex-direction:column;gap:8px;pointer-events:none;' });
    document.body.appendChild(host);
  }
  const color = type === 'error' ? 'var(--crimson)' : type === 'success' ? 'var(--green)' : 'var(--violet)';
  const t = el('div', {
    style: `pointer-events:auto;background:var(--glass-bg-strong);border:1px solid ${color};border-radius:12px;padding:10px 18px;font-size:.85rem;color:var(--text);box-shadow:0 10px 40px rgba(0,0,0,.5);backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);max-width:min(90vw,480px);opacity:0;transform:translateY(8px);transition:all .2s ease;`,
  }, msg);
  host.appendChild(t);
  requestAnimationFrame(() => { t.style.opacity = '1'; t.style.transform = 'translateY(0)'; });
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transform = 'translateY(8px)';
    setTimeout(() => t.remove(), 220);
  }, 3200);
}

// WHAT: render a modal with given content and close handler
// WHY: consistent modal UX
// ABUSE: none
// FAILS: none
function showModal(contentNode, { onClose } = {}) {
  const host = $('#modalHost');
  host.innerHTML = '';
  const backdrop = el('div', { class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true' });
  const close = () => {
    backdrop.remove();
    if (onClose) onClose();
  };
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  const modal = el('div', { class: 'modal' });
  modal.appendChild(contentNode);
  backdrop.appendChild(modal);
  host.appendChild(backdrop);
  // escape to close
  const escHandler = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', escHandler); } };
  document.addEventListener('keydown', escHandler);
  return { close, modal, backdrop };
}

// ─────────────────────────────────────────────────────────────────────────────
//  LINK ACCOUNT MODAL
// ─────────────────────────────────────────────────────────────────────────────
function openLinkModal() {
  if (!state.user) { toast('Please sign in with Discord first.', 'error'); return; }

  // Already linked?
  if (state.linked.length > 0) {
    const body = el('div', { class: 'modal-body' },
      el('p', { class: 'text-dim' }, 'Your Discord account is linked to:'),
      ...state.linked.map(l => el('div', { class: 'stat-line' },
        el('span', { class: 'k' }, l.playerName || l.playerTag),
        el('span', { class: 'v' }, `TH${l.townHall || '?'}`),
      )),
      el('p', { class: 'text-mute', style: 'font-size:.8rem;margin-top:8px;' }, 'Contact a leader if you need to change this link.')
    );
    const head = el('div', { class: 'modal-head' },
      el('div', { class: 'modal-title' }, 'Link Account'),
      el('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => modal.close() }, '×')
    );
    const close = el('button', { class: 'btn', onclick: () => modal.close() }, 'Close');
    const foot = el('div', { class: 'modal-foot' }, close);
    const { close: closeFn, modal } = showModal(el('div', {}, head, body, foot));
    close.onclick = closeFn;
    return;
  }

  // Pending?
  if (state.pendingLink) {
    openPendingModal(state.pendingLink);
    return;
  }

  // Show the input form
  const input = el('input', { class: 'input', placeholder: '#2CUQU8PLL', autocomplete: 'off' });
  const errBox = el('div', { class: 'error-box hidden' });
  const submitBtn = el('button', { class: 'btn btn-primary', type: 'submit' }, 'Submit for Approval');

  const form = el('form', { class: 'modal-body', onsubmit: async (e) => {
    e.preventDefault();
    errBox.classList.add('hidden');
    const tag = input.value.trim();
    if (!tag) { errBox.textContent = 'Please enter your player tag.'; errBox.classList.remove('hidden'); return; }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Checking…';
    try {
      const data = await api('/api/link/request', { method: 'POST', body: { tag } });
      modal.close();
      await refreshLinkStatus();
      renderSidebarUser();
      openPendingModal({
        id: data.requestId,
        code: data.code,
        expiresAt: data.expiresAt,
        playerTag: data.player.tag,
        playerName: data.player.name,
      });
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
      submitBtn.disabled = false;
      submitBtn.textContent = 'Submit for Approval';
    }
  } }, input, errBox, el('div', { class: 'modal-foot' }, submitBtn));

  const head = el('div', { class: 'modal-head' },
    el('div', {},
      el('div', { class: 'modal-title' }, 'Link your Clash of Clans account'),
      el('div', { class: 'card-sub' }, `Clan tag: ${state.mainClanTag}`),
    ),
  );

  const info = el('div', { class: 'card-sub', style: 'margin-bottom:12px;font-size:.8rem;line-height:1.5;' },
    'Enter your in-game player tag. You must already be a member of Young Blood. A leader will approve your request.'
  );

  const { modal } = showModal(el('div', {}, head, info, form));
}

// WHAT: modal that shows the pending link code with a live countdown
// WHY: user must share it with a leader; countdown shows remaining time
// ABUSE: code sharing — defence: warning text + 15-min expiry
// FAILS: auto-refreshes status when countdown ends
function openPendingModal(req) {
  const codeBox = el('div', {
    style: 'font-family:var(--mono);font-size:2rem;font-weight:700;letter-spacing:.2em;text-align:center;padding:20px;border-radius:14px;background:var(--violet-soft);border:1px solid rgba(124,108,240,.3);color:var(--violet-2);',
  }, esc(req.code));
  const countdown = el('div', { style: 'text-align:center;color:var(--text-dim);font-size:.85rem;margin-top:8px;' }, '');
  const warn = el('div', {
    style: 'padding:12px;border-radius:10px;background:var(--crimson-soft);border:1px solid rgba(255,59,92,.3);color:#ffc9d3;font-size:.82rem;line-height:1.5;margin-top:12px;',
  }, '⚠️ Do not share this code with anyone except Leaders / Co-Leaders.');

  const info = el('p', { class: 'text-dim', style: 'font-size:.85rem;margin:0;' },
    `Player: ${esc(req.playerName || '')} (${esc(req.playerTag || '')})`);

  const head = el('div', { class: 'modal-head' },
    el('div', { class: 'modal-title' }, 'Pending Approval'),
  );
  const body = el('div', { class: 'modal-body' },
    info,
    el('div', {}, codeBox, countdown),
    warn,
  );
  const closeBtn = el('button', { class: 'btn' }, 'Close');
  const foot = el('div', { class: 'modal-foot' }, closeBtn);

  const { close } = showModal(el('div', {}, head, body, foot));
  closeBtn.onclick = close;

  const tick = () => {
    const remaining = (req.expiresAt || 0) - Date.now();
    if (remaining <= 0) {
      countdown.textContent = 'Expired — submit a new request';
      clearInterval(interval);
      refreshLinkStatus().then(renderSidebarUser);
      return;
    }
    countdown.textContent = `Expires in ${fmtCountdown(remaining)}`;
  };
  tick();
  const interval = setInterval(tick, 1000);
}

// ─────────────────────────────────────────────────────────────────────────────
//  NOTIFICATION PANEL
// ─────────────────────────────────────────────────────────────────────────────
function toggleNotifications() {
  const existing = $('#notifPanel');
  if (existing) { existing.remove(); return; }

  const panel = el('div', { id: 'notifPanel', class: 'notif-panel' });
  if (state.announcements.length === 0) {
    panel.appendChild(el('div', { class: 'empty-state', style: 'padding:24px;' }, 'No announcements yet.'));
  } else {
    for (const a of state.announcements) {
      const item = el('div', { class: `notif-item${a.viewed ? '' : ' unseen'}` },
        el('h4', {}, a.title),
        el('p', {}, a.body),
        a.poll ? el('div', { style: 'margin-top:8px;padding:8px;border-radius:8px;background:rgba(255,255,255,.03);font-size:.78rem;' },
          el('div', { style: 'font-weight:600;margin-bottom:4px;' }, a.poll.question),
          el('div', { class: 'row', style: 'gap:6px;' },
            el('span', { class: 'pill green' }, `Yes ${a.poll.votes.yes}`),
            el('span', { class: 'pill crimson' }, `No ${a.poll.votes.no}`),
            a.poll.votes.userVote ? el('span', { class: 'pill violet' }, `You: ${a.poll.votes.userVote}`) : null,
          ),
          a.poll.closed ? el('div', { class: 'text-mute', style: 'font-size:.7rem;margin-top:4px;' }, 'Poll closed') :
            state.user ? el('div', { class: 'row', style: 'margin-top:6px;gap:6px;' },
              el('button', { class: 'btn btn-sm', onclick: (e) => { e.stopPropagation(); votePoll(a.poll.id, 'yes'); } }, 'Vote Yes'),
              el('button', { class: 'btn btn-sm', onclick: (e) => { e.stopPropagation(); votePoll(a.poll.id, 'no'); } }, 'Vote No'),
            ) : null,
        ) : null,
        el('div', { class: 'text-mute', style: 'font-size:.7rem;margin-top:6px;' }, timeAgo(a.createdAt)),
      );
      if (!a.viewed && state.user) {
        api(`/api/announcements/${a.id}/view`, { method: 'POST' }).catch(() => {});
      }
      panel.appendChild(item);
    }
  }

  const host = $('#notifHost');
  host.innerHTML = '';
  host.appendChild(panel);
  // close on outside click
  const close = (e) => { if (!panel.contains(e.target) && !$('#bellBtn').contains(e.target)) { panel.remove(); document.removeEventListener('click', close); } };
  setTimeout(() => document.addEventListener('click', close), 0);
}

async function votePoll(pollId, vote) {
  try {
    await api(`/api/polls/${pollId}/vote`, { method: 'POST', body: { vote } });
    await refreshAnnouncements();
    const panel = $('#notifPanel');
    if (panel) { panel.remove(); toggleNotifications(); }
    toast('Vote recorded.', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  SVG CHART — smooth area chart with violet→crimson gradient
// ─────────────────────────────────────────────────────────────────────────────

// WHAT: monotone cubic interpolation between points
// WHY: smooth curves without overshoot
// ABUSE: none
// FAILS: returns a straight line for <2 points
function buildSmoothPath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  const d = [`M ${points[0].x} ${points[0].y}`];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const t = 0.2;
    const cp1x = p1.x + (p2.x - p0.x) * t;
    const cp1y = p1.y + (p2.y - p0.y) * t;
    const cp2x = p2.x - (p3.x - p1.x) * t;
    const cp2y = p2.y - (p3.y - p1.y) * t;
    d.push(`C ${cp1x} ${cp1y} ${cp2x} ${cp2y} ${p2.x} ${p2.y}`);
  }
  return d.join(' ');
}

// WHAT: render a smooth area chart into a container
// WHY: match the reference — dark grid, violet→crimson gradient, hover tooltips
// ABUSE: none
// FAILS: shows empty state on no data
function renderChart(container, series, opts = {}) {
  container.innerHTML = '';
  if (!series || series.length === 0) {
    container.appendChild(el('div', { class: 'empty-state', style: 'padding:60px 20px;' }, 'No data yet. History starts when tracking begins.'));
    return;
  }
  const W = container.clientWidth || 600;
  const H = opts.height || 260;
  const PAD = { t: 20, r: 20, b: 32, l: 44 };
  const innerW = W - PAD.l - PAD.r;
  const innerH = H - PAD.t - PAD.b;

  const values = series.map(s => s.value);
  const maxV = Math.max(...values);
  const minV = Math.min(...values);
  const range = Math.max(1, maxV - minV);
  const yMin = Math.max(0, minV - range * 0.15);
  const yMax = maxV + range * 0.15;

  const points = series.map((s, i) => ({
    x: PAD.l + (innerW * i) / Math.max(1, series.length - 1),
    y: PAD.t + innerH - ((s.value - yMin) / (yMax - yMin)) * innerH,
    value: s.value,
    label: s.label || '',
    t: s.t,
  }));

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.height = H + 'px';

  // Defs: gradients
  const defs = document.createElementNS(svgNS, 'defs');
  const gradStroke = document.createElementNS(svgNS, 'linearGradient');
  gradStroke.setAttribute('id', 'grad-stroke');
  gradStroke.setAttribute('x1', '0'); gradStroke.setAttribute('x2', '1');
  gradStroke.setAttribute('y1', '0'); gradStroke.setAttribute('y2', '0');
  [
    { offset: '0%', color: '#7c6cf0' },
    { offset: '50%', color: '#a97df0' },
    { offset: '100%', color: '#ff3b5c' },
  ].forEach(s => {
    const stop = document.createElementNS(svgNS, 'stop');
    stop.setAttribute('offset', s.offset);
    stop.setAttribute('stop-color', s.color);
    gradStroke.appendChild(stop);
  });
  defs.appendChild(gradStroke);

  const gradFill = document.createElementNS(svgNS, 'linearGradient');
  gradFill.setAttribute('id', 'grad-fill');
  gradFill.setAttribute('x1', '0'); gradFill.setAttribute('x2', '0');
  gradFill.setAttribute('y1', '0'); gradFill.setAttribute('y2', '1');
  [
    { offset: '0%', color: 'rgba(124,108,240,.35)' },
    { offset: '100%', color: 'rgba(124,108,240,0)' },
  ].forEach(s => {
    const stop = document.createElementNS(svgNS, 'stop');
    stop.setAttribute('offset', s.offset);
    stop.setAttribute('stop-color', s.color);
    gradFill.appendChild(stop);
  });
  defs.appendChild(gradFill);
  svg.appendChild(defs);

  // Grid lines
  const grid = document.createElementNS(svgNS, 'g');
  grid.setAttribute('class', 'chart-grid');
  const gridLines = 4;
  for (let i = 0; i <= gridLines; i++) {
    const y = PAD.t + (innerH * i) / gridLines;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', PAD.l);
    line.setAttribute('x2', W - PAD.r);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    grid.appendChild(line);

    // y-axis label
    const val = yMax - ((yMax - yMin) * i) / gridLines;
    const text = document.createElementNS(svgNS, 'text');
    text.setAttribute('x', PAD.l - 8);
    text.setAttribute('y', y + 4);
    text.setAttribute('text-anchor', 'end');
    text.setAttribute('class', 'chart-axis');
    text.textContent = Math.round(val);
    grid.appendChild(text);
  }
  svg.appendChild(grid);

  // Area path
  const pathD = buildSmoothPath(points);
  const areaD = `${pathD} L ${points[points.length - 1].x} ${PAD.t + innerH} L ${points[0].x} ${PAD.t + innerH} Z`;
  const area = document.createElementNS(svgNS, 'path');
  area.setAttribute('d', areaD);
  area.setAttribute('fill', 'url(#grad-fill)');
  svg.appendChild(area);

  // Stroke path
  const stroke = document.createElementNS(svgNS, 'path');
  stroke.setAttribute('d', pathD);
  stroke.setAttribute('fill', 'none');
  stroke.setAttribute('stroke', 'url(#grad-stroke)');
  stroke.setAttribute('stroke-width', '2.5');
  stroke.setAttribute('stroke-linecap', 'round');
  stroke.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(stroke);

  // Hover overlay
  const hoverLine = document.createElementNS(svgNS, 'line');
  hoverLine.setAttribute('stroke', 'rgba(255,255,255,.2)');
  hoverLine.setAttribute('stroke-width', '1');
  hoverLine.setAttribute('y1', PAD.t);
  hoverLine.setAttribute('y2', PAD.t + innerH);
  hoverLine.setAttribute('opacity', '0');
  svg.appendChild(hoverLine);

  const hoverDot = document.createElementNS(svgNS, 'circle');
  hoverDot.setAttribute('r', '5');
  hoverDot.setAttribute('fill', '#7c6cf0');
  hoverDot.setAttribute('stroke', '#fff');
  hoverDot.setAttribute('stroke-width', '2');
  hoverDot.setAttribute('opacity', '0');
  svg.appendChild(hoverDot);

  // X-axis labels (first + last + middle)
  const xLabels = [0, Math.floor(series.length / 2), series.length - 1].filter((v, i, a) => a.indexOf(v) === i);
  xLabels.forEach(i => {
    const p = points[i];
    if (!p) return;
    const text = document.createElementNS(svgNS, 'text');
    text.setAttribute('x', p.x);
    text.setAttribute('y', H - 10);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('class', 'chart-axis');
    text.textContent = p.label || '';
    svg.appendChild(text);
  });

  container.appendChild(svg);

  // Tooltip
  const tooltip = el('div', { class: 'chart-tooltip' });
  container.appendChild(tooltip);
  container.style.position = 'relative';

  const onMove = (e) => {
    const rect = svg.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    // find nearest point
    let best = points[0], bestD = Infinity;
    for (const p of points) {
      const d = Math.abs(p.x - x);
      if (d < bestD) { bestD = d; best = p; }
    }
    hoverLine.setAttribute('x1', best.x);
    hoverLine.setAttribute('x2', best.x);
    hoverLine.setAttribute('opacity', '1');
    hoverDot.setAttribute('cx', best.x);
    hoverDot.setAttribute('cy', best.y);
    hoverDot.setAttribute('opacity', '1');
    tooltip.textContent = `${best.label}: ${fmtNum(best.value)}`;
    tooltip.style.left = `${(best.x / W) * 100}%`;
    tooltip.style.top = `${(best.y / H) * 100}%`;
    tooltip.classList.add('visible');
  };
  const onLeave = () => {
    hoverLine.setAttribute('opacity', '0');
    hoverDot.setAttribute('opacity', '0');
    tooltip.classList.remove('visible');
  };
  svg.addEventListener('mousemove', onMove);
  svg.addEventListener('mouseleave', onLeave);
  svg.addEventListener('touchmove', (e) => { if (e.touches[0]) onMove(e.touches[0]); }, { passive: true });
  svg.addEventListener('touchend', onLeave);

  // Redraw on resize
  if (opts.reflow !== false) {
    const ro = new ResizeObserver(() => {
      if (container.clientWidth && Math.abs(container.clientWidth - W) > 40) {
        renderChart(container, series, { ...opts, reflow: false });
      }
    });
    ro.observe(container);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  VIEW RENDERERS
// ─────────────────────────────────────────────────────────────────────────────
function viewHeader({ title, subtitle, status = 'online', actions = [] }) {
  return el('div', { class: 'page-head' },
    el('div', {},
      el('div', { class: 'page-title' },
        el('span', { class: `status-dot ${status === 'online' ? '' : status}` }),
        el('span', {}, title),
      ),
      subtitle ? el('div', { class: 'page-sub' }, subtitle) : null,
    ),
    actions.length ? el('div', { class: 'row' }, ...actions) : null,
  );
}

// ── OVERVIEW VIEW ──────────────────────────────────────────────────────────
async function viewOverview(container) {
  container.innerHTML = '';
  container.appendChild(el('div', { class: 'skeleton', style: 'height:60px;' }));

  try {
    const clan = await api('/api/clan/main');
    container.innerHTML = '';

    container.appendChild(viewHeader({
      title: `${clan.name} - Main Clan`,
      subtitle: `Clan tag: ${clan.tag} · Level ${clan.clanLevel}`,
      status: 'online',
    }));

    // Tabs
    const tabs = el('div', { class: 'tabs' },
      el('button', { class: 'tab active' }, 'Overview'),
      el('button', { class: 'tab', onclick: () => navigate('/wars') }, 'Wars'),
      el('button', { class: 'tab', onclick: () => navigate('/cwl') }, 'CWL'),
    );
    container.appendChild(tabs);

    // Stat cards
    const stats = el('div', { class: 'grid grid-4' },
      statCard('Members', `${clan.members}/50`, 'clan', 'violet'),
      statCard('Clan Points', fmtNum(clan.clanPoints), 'trophy', 'violet'),
      statCard('War Wins', fmtNum(clan.warWins), 'war', 'crimson'),
      statCard('Win Streak', fmtNum(clan.warWinStreak), 'flame', 'amber'),
    );
    container.appendChild(stats);

    // Main grid: chart + details
    const chartCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', {},
          el('div', { class: 'card-title' }, 'Clan Activity'),
          el('div', { class: 'card-sub' }, 'Trophy trend over time'),
        ),
      ),
      (() => {
        const wrap = el('div', { class: 'chart-wrap' });
        // Generate sample trend from member trophies
        const members = clan.memberList || [];
        const sorted = members.slice(0, 20).sort((a, b) => (b.trophies || 0) - (a.trophies || 0));
        const series = sorted.map((m, i) => ({
          label: m.name?.slice(0, 8) || `#${i}`,
          value: m.trophies || 0,
        }));
        if (series.length === 0) series.push({ label: 'Now', value: clan.clanPoints || 0 });
        setTimeout(() => renderChart(wrap, series), 0);
        return wrap;
      })(),
    );

    const detailsCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, 'Clan Details')),
      el('div', { class: 'stack' },
        statLine('Location', clan.location?.name || 'International'),
        statLine('War League', clan.warLeague?.name || '—'),
        statLine('War Record', `${clan.warWins}W · ${clan.warTies}T · ${clan.warLosses}L`),
        statLine('Required TH', `TH${clan.requiredTownhallLevel || '?'}`),
        statLine('Type', clan.type || 'Open'),
        statLine('Frequency', clan.warFrequency || '—'),
      ),
      el('div', { class: 'quick-actions', style: 'margin-top:16px;' },
        el('button', { class: 'btn btn-primary', onclick: () => navigate('/wars') }, 'View Current War'),
        el('button', { class: 'btn', onclick: () => navigate('/players') }, 'Search Players'),
        el('button', { class: 'btn', onclick: () => navigate('/gamedata') }, 'Game Data'),
      ),
    );

    container.appendChild(el('div', { class: 'grid grid-2-1' }, chartCard, detailsCard));

    // Member list
    const memberCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'card-title' }, `Members (${clan.memberList?.length || 0})`),
      ),
      el('div', {},
        ...(clan.memberList || []).slice(0, 50).map(m =>
          el('div', { class: 'member-row', onclick: () => navigate(`/players?tag=${encodeURIComponent(m.tag)}`) },
            el('div', { class: 'avatar-md' }, el('span', {}, (m.name?.[0] || '?').toUpperCase())),
            el('div', { style: 'flex:1;min-width:0;' },
              el('div', { class: 'strong' }, esc(m.name)),
              el('div', { class: 'text-mute', style: 'font-size:.75rem;' }, `${m.tag} · TH${m.townHallLevel || '?'}`),
            ),
            el('div', { class: 'text-dim', style: 'font-size:.8rem;text-align:right;' },
              el('div', {}, `🏆 ${fmtNum(m.trophies)}`),
              el('div', { class: 'text-mute', style: 'font-size:.7rem;' }, `${fmtNum(m.donations)} donated`),
            ),
          ),
        ),
      ),
    );
    container.appendChild(memberCard);
  } catch (err) {
    container.innerHTML = '';
    container.appendChild(viewHeader({ title: 'Overview', status: 'offline' }));
    container.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

function statCard(label, value, icon, variant = 'violet') {
  return el('div', { class: 'stat' },
    el('div', { class: `stat-icon ${variant === 'violet' ? '' : variant}` }, iconSvg(icon)),
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value' }, value),
  );
}

function statLine(k, v) {
  return el('div', { class: 'stat-line' },
    el('span', { class: 'k' }, k),
    el('span', { class: 'v' }, v),
  );
}

function iconSvg(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const paths = {
    clan: ['M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2', 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'],
    trophy: ['M6 9H4.5a2.5 2.5 0 0 1 0-5H6', 'M18 9h1.5a2.5 2.5 0 0 0 0-5H18', 'M4 22h16', 'M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22', 'M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22', 'M18 2H6v7a6 6 0 0 0 12 0V2z'],
    war: ['M14.5 17.5L3 6V3h3l11.5 11.5', 'M13 19l6-6', 'M16 16l4 4', 'M19 21l2-2'],
    flame: ['M12 2c1 3 4 5 4 9a4 4 0 1 1-8 0c0-1 .5-2 1-3'],
    players: ['M12 8a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2'],
  };
  (paths[name] || []).forEach(d => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

// ── PLAYERS VIEW ───────────────────────────────────────────────────────────
async function viewPlayers(container, query) {
  container.innerHTML = '';
  container.appendChild(viewHeader({
    title: 'Players',
    subtitle: 'Search by player tag to see full stats, troops, heroes, achievements',
  }));

  const input = el('input', { class: 'input', placeholder: '#PLAYERTAG', value: query?.tag || '', style: 'max-width:320px;' });
  const searchBtn = el('button', { class: 'btn btn-primary' }, 'Search');
  const profileHost = el('div', {});

  const doSearch = async () => {
    const tag = input.value.trim();
    if (!tag) return;
    profileHost.innerHTML = '';
    profileHost.appendChild(el('div', { class: 'skeleton', style: 'height:200px;' }));
    try {
      const player = await api(`/api/player/${encodeURIComponent(tag)}`);
      profileHost.innerHTML = '';
      profileHost.appendChild(renderPlayerProfile(player));
    } catch (err) {
      profileHost.innerHTML = '';
      profileHost.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };
  searchBtn.onclick = doSearch;
  input.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };

  container.appendChild(el('div', { class: 'row', style: 'margin-bottom:8px;' }, input, searchBtn));
  container.appendChild(profileHost);

  if (query?.tag) doSearch();
}

function renderPlayerProfile(p) {
  const card = el('div', { class: 'card' });

  // Header
  card.appendChild(el('div', { class: 'row', style: 'margin-bottom:16px;' },
    el('div', { class: 'avatar-lg' }, (p.name?.[0] || '?').toUpperCase()),
    el('div', { style: 'flex:1;min-width:0;' },
      el('h2', {}, esc(p.name)),
      el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, `${p.tag} · TH${p.townHallLevel || '?'} · Lvl ${p.expLevel || '?'}`),
      p.clan ? el('div', { class: 'row', style: 'margin-top:6px;gap:6px;' },
        el('span', { class: 'pill violet' }, p.clan.name),
        el('span', { class: 'pill' }, p.role || 'member'),
      ) : null,
    ),
  ));

  // Stats grid
  const stats = el('div', { class: 'grid grid-4', style: 'margin-bottom:16px;' },
    statCard('Trophies', fmtNum(p.trophies), 'trophy'),
    statCard('Best', fmtNum(p.bestTrophies), 'trophy', 'amber'),
    statCard('War Stars', fmtNum(p.warStars), 'war', 'crimson'),
    statCard('Donations', fmtNum(p.donations), 'clan', 'green'),
  );
  card.appendChild(stats);

  // Heroes / Troops / Spells
  const sections = [
    { title: 'Heroes', items: (p.heroes || []).map(h => `${h.name} Lv${h.level}/${h.maxLevel}`) },
    { title: 'Troops', items: (p.troops || []).map(t => `${t.name} Lv${t.level}/${t.maxLevel}`) },
    { title: 'Spells', items: (p.spells || []).map(s => `${s.name} Lv${s.level}/${s.maxLevel}`) },
    { title: 'Equipment', items: (p.heroEquipment || []).map(e => `${e.name} Lv${e.level}/${e.maxLevel}`) },
  ];

  for (const s of sections) {
    if (!s.items.length) continue;
    card.appendChild(el('div', { style: 'margin-top:16px;' },
      el('h3', { style: 'margin-bottom:8px;' }, s.title),
      el('div', { class: 'row', style: 'gap:6px;flex-wrap:wrap;' },
        ...s.items.map(txt => el('span', { class: 'pill' }, txt))
      ),
    ));
  }

  // Achievements
  if (p.achievements?.length) {
    card.appendChild(el('div', { style: 'margin-top:16px;' },
      el('h3', { style: 'margin-bottom:8px;' }, 'Achievements'),
      el('div', { class: 'stack' },
        ...p.achievements.map(a => el('div', { class: 'stat-line' },
          el('span', { class: 'k' }, `${'★'.repeat(a.stars)}${'☆'.repeat(3 - a.stars)} ${a.name}`),
          el('span', { class: 'v' }, `${fmtNum(a.value)} / ${fmtNum(a.target)}`),
        ))
      ),
    ));
  }

  return card;
}

// ── CLANS VIEW ─────────────────────────────────────────────────────────────
async function viewClans(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Clans', subtitle: 'Search clans by name or tag' }));
  const input = el('input', { class: 'input', placeholder: 'Clan name…', style: 'max-width:320px;' });
  const btn = el('button', { class: 'btn btn-primary' }, 'Search');
  const results = el('div', { class: 'stack', style: 'margin-top:16px;' });

  const doSearch = async () => {
    const name = input.value.trim();
    if (name.length < 2) return;
    results.innerHTML = '';
    results.appendChild(el('div', { class: 'skeleton', style: 'height:80px;' }));
    try {
      const data = await api(`/api/clan/search?name=${encodeURIComponent(name)}`);
      results.innerHTML = '';
      if (!data.items?.length) { results.appendChild(el('div', { class: 'empty-state' }, 'No clans found.')); return; }
      for (const c of data.items) {
        results.appendChild(el('div', { class: 'card', style: 'cursor:pointer;', onclick: () => showClanDetail(c.tag) },
          el('div', { class: 'row-between' },
            el('div', {},
              el('div', { class: 'strong', style: 'font-size:1rem;' }, esc(c.name)),
              el('div', { class: 'text-mute', style: 'font-size:.78rem;' }, `${c.tag} · Lvl ${c.clanLevel} · ${c.members}/50`),
            ),
            el('div', { class: 'row' },
              el('span', { class: 'pill violet' }, `🏆 ${fmtNum(c.clanPoints)}`),
              el('span', { class: 'pill' }, c.warLeague?.name || 'No League'),
            ),
          ),
        ));
      }
    } catch (err) {
      results.innerHTML = '';
      results.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };
  btn.onclick = doSearch;
  input.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };

  container.appendChild(el('div', { class: 'row' }, input, btn));
  container.appendChild(results);
}

async function showClanDetail(tag) {
  const host = el('div', {});
  const head = el('div', { class: 'modal-head' }, el('div', { class: 'modal-title' }, 'Loading…'));
  const body = el('div', { class: 'modal-body' }, el('div', { class: 'skeleton', style: 'height:120px;' }));
  const closeBtn = el('button', { class: 'btn' }, 'Close');
  const foot = el('div', { class: 'modal-foot' }, closeBtn);
  host.appendChild(head); host.appendChild(body); host.appendChild(foot);
  const { close } = showModal(host);
  closeBtn.onclick = close;

  try {
    const c = await api(`/api/clan/${encodeURIComponent(tag)}`);
    head.innerHTML = '';
    head.appendChild(el('div', { class: 'modal-title' }, esc(c.name)));
    body.innerHTML = '';
    body.appendChild(el('div', { class: 'stack' },
      statLine('Tag', c.tag),
      statLine('Level', String(c.clanLevel)),
      statLine('Members', `${c.members}/50`),
      statLine('Points', fmtNum(c.clanPoints)),
      statLine('War Record', `${c.warWins}W · ${c.warTies}T · ${c.warLosses}L`),
      statLine('War League', c.warLeague?.name || '—'),
      statLine('Location', c.location?.name || '—'),
    ));
    if (c.memberList?.length) {
      body.appendChild(el('h3', { style: 'margin:16px 0 8px;' }, 'Members'));
      for (const m of c.memberList.slice(0, 20)) {
        body.appendChild(el('div', { class: 'stat-line' },
          el('span', { class: 'k' }, esc(m.name)),
          el('span', { class: 'v' }, `TH${m.townHallLevel} · 🏆${fmtNum(m.trophies)}`),
        ));
      }
    }
  } catch (err) {
    body.innerHTML = '';
    body.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ── COMPARE VIEW ───────────────────────────────────────────────────────────
async function viewCompare(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Compare', subtitle: 'Compare two players or two clans side-by-side' }));

  const tabs = el('div', { class: 'tabs' },
    el('button', { class: 'tab active', id: 'comparePlayersTab' }, 'Players'),
    el('button', { class: 'tab', id: 'compareClansTab' }, 'Clans'),
  );
  container.appendChild(tabs);
  const content = el('div', { style: 'margin-top:16px;' });
  container.appendChild(content);

  const renderPlayers = () => {
    content.innerHTML = '';
    const a = el('input', { class: 'input', placeholder: '#PlayerA', value: '' });
    const b = el('input', { class: 'input', placeholder: '#PlayerB', value: '' });
    const btn = el('button', { class: 'btn btn-primary' }, 'Compare');
    const results = el('div', { style: 'margin-top:16px;' });

    btn.onclick = async () => {
      results.innerHTML = '<div class="skeleton" style="height:200px;"></div>';
      try {
        const data = await api('/api/compare/players', { method: 'POST', body: { tagA: a.value, tagB: b.value } });
        results.innerHTML = '';
        results.appendChild(renderPlayerCompare(data));
      } catch (err) {
        results.innerHTML = '';
        results.appendChild(el('div', { class: 'error-box' }, err.message));
      }
    };

    content.appendChild(el('div', { class: 'grid grid-2', style: 'gap:8px;' }, a, b));
    content.appendChild(el('div', { style: 'margin-top:8px;' }, btn));
    content.appendChild(results);
  };

  const renderClans = () => {
    content.innerHTML = '';
    const a = el('input', { class: 'input', placeholder: '#ClanA', value: '' });
    const b = el('input', { class: 'input', placeholder: '#ClanB', value: '' });
    const btn = el('button', { class: 'btn btn-primary' }, 'Compare');
    const results = el('div', { style: 'margin-top:16px;' });

    btn.onclick = async () => {
      results.innerHTML = '<div class="skeleton" style="height:200px;"></div>';
      try {
        const data = await api('/api/compare/clans', { method: 'POST', body: { tagA: a.value, tagB: b.value } });
        results.innerHTML = '';
        results.appendChild(renderClanCompare(data));
      } catch (err) {
        results.innerHTML = '';
        results.appendChild(el('div', { class: 'error-box' }, err.message));
      }
    };

    content.appendChild(el('div', { class: 'grid grid-2', style: 'gap:8px;' }, a, b));
    content.appendChild(el('div', { style: 'margin-top:8px;' }, btn));
    content.appendChild(results);
  };

  $('#comparePlayersTab').onclick = () => {
    $('#comparePlayersTab').classList.add('active');
    $('#compareClansTab').classList.remove('active');
    renderPlayers();
  };
  $('#compareClansTab').onclick = () => {
    $('#compareClansTab').classList.add('active');
    $('#comparePlayersTab').classList.remove('active');
    renderClans();
  };
  renderPlayers();
}

function renderPlayerCompare(data) {
  const { playerA, playerB } = data;
  const fields = ['townHallLevel', 'expLevel', 'trophies', 'bestTrophies', 'warStars', 'attackWins', 'defenseWins', 'donations', 'donationsReceived', 'clanCapitalContributions', 'builderBaseTrophies'];
  return el('div', { class: 'card' },
    el('div', { class: 'grid grid-2', style: 'gap:16px;margin-bottom:16px;' },
      el('div', {}, el('h3', {}, esc(playerA.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, playerA.tag)),
      el('div', {}, el('h3', {}, esc(playerB.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, playerB.tag)),
    ),
    ...fields.map(f => {
      const a = playerA[f] ?? 0, b = playerB[f] ?? 0;
      const diff = a - b;
      const cls = diff > 0 ? 'text-green' : diff < 0 ? 'text-crimson' : 'text-mute';
      return el('div', { class: 'stat-line' },
        el('span', { class: 'v', style: 'width:30%;text-align:left;' }, String(a)),
        el('span', { class: 'k', style: 'text-align:center;flex:1;' }, f),
        el('span', { class: `v ${cls}`, style: 'width:30%;text-align:right;' }, String(b)),
      );
    }),
  );
}

function renderClanCompare(data) {
  const { clanA, clanB } = data;
  const fields = ['level', 'points', 'warWins', 'warTies', 'warLosses', 'warWinStreak', 'members', 'averageTownHall', 'totalDonations'];
  return el('div', { class: 'card' },
    el('div', { class: 'grid grid-2', style: 'gap:16px;margin-bottom:16px;' },
      el('div', {}, el('h3', {}, esc(clanA.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, clanA.tag)),
      el('div', {}, el('h3', {}, esc(clanB.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, clanB.tag)),
    ),
    ...fields.map(f => {
      const a = clanA[f] ?? 0, b = clanB[f] ?? 0;
      const aNum = Number(a), bNum = Number(b);
      const diff = aNum - bNum;
      const cls = diff > 0 ? 'text-green' : diff < 0 ? 'text-crimson' : 'text-mute';
      return el('div', { class: 'stat-line' },
        el('span', { class: 'v', style: 'width:30%;text-align:left;' }, String(a)),
        el('span', { class: 'k', style: 'text-align:center;flex:1;' }, f),
        el('span', { class: `v ${cls}`, style: 'width:30%;text-align:right;' }, String(b)),
      );
    }),
  );
}

// ── WARS VIEW ──────────────────────────────────────────────────────────────
async function viewWars(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Wars', subtitle: 'Current war, war log and analytics' }));

  const tabs = el('div', { class: 'tabs' },
    el('button', { class: 'tab active', id: 'warCurrentTab' }, 'Current War'),
    el('button', { class: 'tab', id: 'warLogTab' }, 'War Log'),
  );
  container.appendChild(tabs);
  const content = el('div', { style: 'margin-top:16px;' });
  container.appendChild(content);

  const renderCurrent = async () => {
    content.innerHTML = '<div class="skeleton" style="height:200px;"></div>';
    try {
      const war = await api(`/api/clan/${encodeURIComponent(state.mainClanTag)}/currentwar`);
      content.innerHTML = '';
      if (war.state === 'notInWar') {
        content.appendChild(el('div', { class: 'empty-state' }, 'The clan is not currently in a war.'));
        return;
      }
      content.appendChild(el('div', { class: 'card' },
        el('div', { class: 'card-head' },
          el('div', { class: 'card-title' }, `War ${war.state || ''}`),
          el('span', { class: 'pill violet' }, `${war.teamSize || 0}v${war.teamSize || 0}`),
        ),
        el('div', { class: 'grid grid-2', style: 'gap:12px;' },
          warCard(war.clan, 'Our Clan'),
          warCard(war.opponent, 'Opponent'),
        ),
      ));
    } catch (err) {
      content.innerHTML = '';
      content.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };

  const renderLog = async () => {
    content.innerHTML = '<div class="skeleton" style="height:200px;"></div>';
    try {
      const log = await api(`/api/clan/${encodeURIComponent(state.mainClanTag)}/warlog?limit=20`);
      content.innerHTML = '';
      if (!log.items?.length) { content.appendChild(el('div', { class: 'empty-state' }, 'No war log available (private or empty).')); return; }
      const card = el('div', { class: 'card' },
        el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, 'Recent Wars')),
      );
      for (const w of log.items) {
        const outcome = w.result === 'win' ? 'green' : w.result === 'lose' ? 'crimson' : 'amber';
        card.appendChild(el('div', { class: 'stat-line' },
          el('span', { class: 'k' }, `${w.opponent?.name || 'Unknown'} · ${fmtDate(w.endTime)}`),
          el('span', { class: `pill ${outcome}` }, w.result?.toUpperCase() || '—'),
        ));
      }
      content.appendChild(card);
    } catch (err) {
      content.innerHTML = '';
      content.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };

  $('#warCurrentTab').onclick = () => {
    $('#warCurrentTab').classList.add('active');
    $('#warLogTab').classList.remove('active');
    renderCurrent();
  };
  $('#warLogTab').onclick = () => {
    $('#warLogTab').classList.add('active');
    $('#warCurrentTab').classList.remove('active');
    renderLog();
  };
  renderCurrent();
}

function warCard(side, label) {
  if (!side) return el('div', { class: 'card' }, el('div', { class: 'card-sub' }, label), '—');
  return el('div', { class: 'card', style: 'padding:14px;' },
    el('div', { class: 'card-sub' }, label),
    el('h3', { style: 'margin:4px 0;' }, esc(side.name)),
    el('div', { class: 'row', style: 'gap:6px;margin-top:6px;' },
      el('span', { class: 'pill violet' }, `⭐ ${side.stars || 0}`),
      el('span', { class: 'pill' }, `${side.destructionPercentage?.toFixed(1) || 0}%`),
      el('span', { class: 'pill' }, `${side.attacks || 0}/${side.attacks ? side.attacks : '?'} atk`),
    ),
  );
}

// ── CWL VIEW ───────────────────────────────────────────────────────────────
async function viewCwl(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'CWL', subtitle: 'Clan War Leagues — current season' }));
  try {
    const group = await api(`/api/clan/${encodeURIComponent(state.mainClanTag)}/cwl`);
    container.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'card-title' }, group.season || 'CWL Season'),
        el('span', { class: 'pill violet' }, group.state || 'preparation'),
      ),
      el('div', { class: 'stack' },
        ...(group.clans || []).map(c => el('div', { class: 'stat-line' },
          el('span', { class: 'k' }, esc(c.name)),
          el('span', { class: 'v' }, `${c.stars || 0}⭐ · ${c.destructionPercentage?.toFixed(1) || 0}%`),
        )),
      ),
    ));
  } catch (err) {
    container.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ── JOIN / LEAVE VIEW ──────────────────────────────────────────────────────
async function viewJoinLeave(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Join / Leave', subtitle: 'Roster changes tracked from snapshots' }));
  try {
    const data = await api('/api/analytics/roster?days=30');
    const chartWrap = el('div', { class: 'chart-wrap' });
    container.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'card-title' }, 'Net Member Change'),
        el('div', { class: 'card-sub' }, data.note || ''),
      ),
      chartWrap,
    ));
    setTimeout(() => {
      const series = (data.series || []).map(s => ({
        label: new Date(s.t).toISOString().slice(5, 10),
        value: s.net || 0,
      }));
      renderChart(chartWrap, series);
    }, 0);

    const eventsCard = el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, 'Recent Events')),
    );
    if (!data.events?.length) eventsCard.appendChild(el('div', { class: 'empty-state' }, 'No events recorded yet.'));
    else data.events.slice(0, 50).forEach(e => {
      eventsCard.appendChild(el('div', { class: 'stat-line' },
        el('span', { class: 'k' }, `${esc(e.playerName || e.playerTag)} ${e.type === 'join' ? 'joined' : 'left'}`),
        el('span', { class: 'v text-mute' }, timeAgo(e.at)),
      ));
    });
    container.appendChild(eventsCard);
  } catch (err) {
    container.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ── RANKINGS VIEW ──────────────────────────────────────────────────────────
async function viewRankings(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Rankings', subtitle: 'Clan rank trend over time' }));
  try {
    const data = await api('/api/analytics/rankings');
    if (!data || data.length === 0) {
      container.appendChild(el('div', { class: 'empty-state' }, 'No ranking snapshots yet. Check back later.'));
      return;
    }
    const chartWrap = el('div', { class: 'chart-wrap' });
    container.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, 'Rank')),
      chartWrap,
    ));
    setTimeout(() => {
      const series = data.map(s => ({
        label: new Date(s.at).toISOString().slice(5, 10),
        value: s.rank || 0,
      })).reverse();
      renderChart(chartWrap, series);
    }, 0);
  } catch (err) {
    container.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ── GAME DATA VIEW ─────────────────────────────────────────────────────────
async function viewGameData(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Game Data', subtitle: 'Search buildings, troops, heroes, spells and more' }));
  const input = el('input', { class: 'input', placeholder: 'Search e.g. "dragon", "cannon"…', style: 'max-width:320px;' });
  const btn = el('button', { class: 'btn btn-primary' }, 'Search');
  const results = el('div', { class: 'stack', style: 'margin-top:16px;' });

  const doSearch = async () => {
    const q = input.value.trim();
    if (!q) return;
    results.innerHTML = '<div class="skeleton" style="height:120px;"></div>';
    try {
      const data = await api(`/api/game/search?q=${encodeURIComponent(q)}`);
      results.innerHTML = '';
      if (!data?.length) { results.appendChild(el('div', { class: 'empty-state' }, 'No results.')); return; }
      for (const item of data) {
        results.appendChild(el('div', { class: 'card', style: 'cursor:pointer;', onclick: () => loadGameItem(item.id, item.namespace) },
          el('div', { class: 'row-between' },
            el('div', {},
              el('div', { class: 'strong' }, esc(item.name)),
              el('div', { class: 'text-mute', style: 'font-size:.78rem;' }, item.category),
            ),
            el('span', { class: 'pill' }, item.namespace),
          ),
        ));
      }
    } catch (err) {
      results.innerHTML = '';
      results.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };
  btn.onclick = doSearch;
  input.onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
  container.appendChild(el('div', { class: 'row' }, input, btn));
  container.appendChild(results);
}

async function loadGameItem(id, ns) {
  const host = el('div', {});
  const head = el('div', { class: 'modal-head' }, el('div', { class: 'modal-title' }, 'Loading…'));
  const body = el('div', { class: 'modal-body' }, el('div', { class: 'skeleton', style: 'height:180px;' }));
  const closeBtn = el('button', { class: 'btn' }, 'Close');
  const foot = el('div', { class: 'modal-foot' }, closeBtn);
  host.append(head, body, foot);
  const { close } = showModal(host);
  closeBtn.onclick = close;
  try {
    const item = await api(`/api/game/item/${encodeURIComponent(id)}?ns=${encodeURIComponent(ns || 'home')}`);
    head.innerHTML = '';
    head.appendChild(el('div', { class: 'modal-title' }, esc(item.name)));
    body.innerHTML = '';
    if (item.levels?.length) {
      body.appendChild(el('h3', { style: 'margin-bottom:8px;' }, `Levels (${item.levels.length})`));
      const tbl = el('div', { class: 'table-wrap' },
        el('table', {},
          el('thead', {}, el('tr', {}, el('th', {}, 'Lvl'), el('th', {}, 'Damage'), el('th', {}, 'HP'), el('th', {}, 'Cost'), el('th', {}, 'Time'))),
          el('tbody', {},
            ...item.levels.slice(0, 20).map((l, i) => el('tr', { class: 'no-hover' },
              el('td', {}, String(i + 1)),
              el('td', {}, String(l.damage || l.dps || '—')),
              el('td', {}, String(l.hp || l.hitpoints || '—')),
              el('td', {}, l.buildCost ? fmtNum(l.buildCost) : '—'),
              el('td', {}, l.buildTime ? `${Math.floor(l.buildTime / 3600)}h` : '—'),
            )),
          ),
        ),
      );
      body.appendChild(tbl);
    } else {
      body.appendChild(el('div', { class: 'text-mute' }, 'No level data available for this item.'));
    }
  } catch (err) {
    body.innerHTML = '';
    body.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ── GAME COMPARE VIEW ──────────────────────────────────────────────────────
async function viewGameCompare(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Compare Items', subtitle: 'Compare two game items or two levels' }));
  const a = el('input', { class: 'input', placeholder: 'Item A (id or name)' });
  const b = el('input', { class: 'input', placeholder: 'Item B (id or name)' });
  const la = el('input', { class: 'input', placeholder: 'Level A (optional)', type: 'number', min: 1 });
  const lb = el('input', { class: 'input', placeholder: 'Level B (optional)', type: 'number', min: 1 });
  const btn = el('button', { class: 'btn btn-primary' }, 'Compare');
  const results = el('div', { style: 'margin-top:16px;' });

  btn.onclick = async () => {
    results.innerHTML = '<div class="skeleton" style="height:200px;"></div>';
    try {
      const data = await api('/api/game/compare', { method: 'POST', body: {
        itemA: a.value.trim(), itemB: b.value.trim(),
        levelA: la.value ? Number(la.value) : undefined,
        levelB: lb.value ? Number(lb.value) : undefined,
      }});
      results.innerHTML = '';
      results.appendChild(el('div', { class: 'card' },
        el('div', { class: 'grid grid-2', style: 'gap:12px;' },
          el('div', {}, el('h3', {}, esc(data.itemA.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, `Lvl ${data.itemA.selectedLevel} / ${data.itemA.levels}`)),
          el('div', {}, el('h3', {}, esc(data.itemB.name)), el('div', { class: 'text-mute', style: 'font-size:.8rem;' }, `Lvl ${data.itemB.selectedLevel} / ${data.itemB.levels}`)),
        ),
      ));
    } catch (err) {
      results.innerHTML = '';
      results.appendChild(el('div', { class: 'error-box' }, err.message));
    }
  };

  container.appendChild(el('div', { class: 'grid grid-2', style: 'gap:8px;' }, a, b, la, lb));
  container.appendChild(el('div', { style: 'margin-top:8px;' }, btn));
  container.appendChild(results);
}

// ── ADMIN VIEW ─────────────────────────────────────────────────────────────
async function viewAdmin(container) {
  container.innerHTML = '';
  container.appendChild(viewHeader({ title: 'Admin Panel', subtitle: 'Restricted area', status: 'warning' }));

  if (!state.adminToken) {
    const user = el('input', { class: 'input', placeholder: 'Admin username' });
    const pass = el('input', { class: 'input', type: 'password', placeholder: 'Password' });
    const errBox = el('div', { class: 'error-box hidden' });
    const btn = el('button', { class: 'btn btn-primary' }, 'Authenticate');

    btn.onclick = async () => {
      errBox.classList.add('hidden');
      if (!state.user) { errBox.textContent = 'You must sign in with Discord first.'; errBox.classList.remove('hidden'); return; }
      btn.disabled = true; btn.textContent = 'Checking…';
      try {
        const data = await api('/api/admin/login', { method: 'POST', body: { username: user.value, password: pass.value } });
        state.adminToken = data.token;
        state.adminUser = data.admin;
        store.set('yb_admin_token', data.token);
        viewAdmin(container);
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
        btn.disabled = false; btn.textContent = 'Authenticate';
      }
    };

    container.appendChild(el('div', { class: 'card', style: 'max-width:400px;' },
      el('div', { class: 'stack' },
        el('p', { class: 'text-dim', style: 'font-size:.85rem;margin:0;' }, 'Enter your admin credentials. Your Discord account must match.'),
        user, pass, errBox, btn,
      ),
    ));
    return;
  }

  // Admin dashboard
  try {
    const dash = await api('/api/admin/dashboard', { admin: true });
    container.appendChild(el('div', { class: 'grid grid-4' },
      statCard('Linked Users', fmtNum(dash.counts.linkedUsers), 'players', 'violet'),
      statCard('Pending Requests', fmtNum(dash.counts.pendingRequests), 'clan', 'amber'),
      statCard('Announcements', fmtNum(dash.counts.announcements), 'war', 'violet'),
      statCard('API Health', dash.apiHealth, 'flame', dash.apiHealth === 'online' ? 'green' : 'crimson'),
    ));

    // Link requests
    const reqs = await api('/api/admin/link-requests?status=pending', { admin: true });
    const reqCard = el('div', { class: 'card' }, el('div', { class: 'card-head' }, el('div', { class: 'card-title' }, 'Link Requests')));
    if (!reqs?.length) reqCard.appendChild(el('div', { class: 'empty-state' }, 'No pending requests.'));
    else {
      const table = el('div', { class: 'table-wrap' }, el('table', {},
        el('thead', {}, el('tr', {}, ...['Discord', 'Player', 'TH', 'Code', 'Action'].map(h => el('th', {}, h)))),
        el('tbody', {}, ...reqs.map(r => el('tr', { class: 'no-hover' },
          el('td', {}, esc(r.discordUsername)),
          el('td', {}, `${esc(r.playerName || '')} ${esc(r.playerTag)}`),
          el('td', {}, `TH${r.townHall || '?'}`),
          el('td', { style: 'font-family:var(--mono);' }, r.code),
          el('td', {},
            el('button', { class: 'btn btn-sm', style: 'margin-right:4px;', onclick: async () => {
              try { await api(`/api/admin/link-requests/${r.id}/accept`, { method: 'POST', admin: true, body: {} }); toast('Accepted.', 'success'); viewAdmin(container); }
              catch (e) { toast(e.message, 'error'); }
            }}, 'Accept'),
            el('button', { class: 'btn btn-sm btn-danger', onclick: async () => {
              try { await api(`/api/admin/link-requests/${r.id}/deny`, { method: 'POST', admin: true, body: {} }); toast('Denied.', 'success'); viewAdmin(container); }
              catch (e) { toast(e.message, 'error'); }
            }}, 'Deny'),
          ),
        ))),
      ));
      reqCard.appendChild(table);
    }
    container.appendChild(reqCard);

    // Command console + logout
    const cmd = el('input', { class: 'input', placeholder: 'Type "help" for commands…' });
    const cmdOut = el('pre', { class: 'text-mono', style: 'font-size:.8rem;color:var(--text-dim);margin-top:8px;white-space:pre-wrap;' }, '');
    const runBtn = el('button', { class: 'btn btn-primary' }, 'Run');
    runBtn.onclick = async () => {
      const c = cmd.value.trim();
      if (!c) return;
      try {
        const data = await api('/api/admin/console', { method: 'POST', admin: true, body: { command: c } });
        cmdOut.textContent = typeof data.result === 'string' ? data.result : JSON.stringify(data.result, null, 2);
      } catch (err) {
        cmdOut.textContent = 'Error: ' + err.message;
      }
    };
    const logoutBtn = el('button', { class: 'btn btn-danger' }, 'Admin Logout');
    logoutBtn.onclick = async () => {
      try { await api('/api/admin/logout', { method: 'POST', admin: true }); } catch {}
      state.adminToken = null; state.adminUser = null; store.del('yb_admin_token');
      viewAdmin(container);
    };
    container.appendChild(el('div', { class: 'card' },
      el('div', { class: 'card-head' },
        el('div', { class: 'card-title' }, 'Command Console'),
        logoutBtn,
      ),
      el('div', { class: 'row' }, cmd, runBtn),
      cmdOut,
    ));
  } catch (err) {
    if (err.message.includes('401') || err.message.includes('expired')) {
      state.adminToken = null; state.adminUser = null; store.del('yb_admin_token');
      viewAdmin(container);
      return;
    }
    container.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  ROUTER
// ─────────────────────────────────────────────────────────────────────────────

// WHAT: parse hash into route + query
// WHY: simple client-side routing without a framework
// ABUSE: none
// FAILS: falls back to /overview
function parseHash() {
  const hash = window.location.hash.replace(/^#/, '') || '/overview';
  const [path, qs] = hash.split('?');
  const params = new URLSearchParams(qs || '');
  return { path: path || '/overview', params };
}

// WHAT: navigate to a route
// WHY: update hash + trigger render
// ABUSE: none
// FAILS: none
function navigate(path) {
  window.location.hash = path;
}

// WHAT: render the view for the current route
// WHY: central switch for all views
// ABUSE: none
// FAILS: shows error view on exception
async function renderRoute() {
  const { path, params } = parseHash();
  const view = $('#view');
  const current = $('#breadcrumbCurrent');

  // update active nav
  const routeKey = path.split('/')[1] || 'overview';
  $$('.nav-item').forEach(a => a.classList.toggle('active', a.dataset.route === routeKey));

  const titles = {
    overview: 'Overview', clans: 'Clans', players: 'Players', compare: 'Compare',
    wars: 'Wars', cwl: 'CWL', joinleave: 'Join / Leave', rankings: 'Rankings',
    gamedata: 'Game Data', gamecompare: 'Compare Items', admin: 'Admin Panel',
  };
  current.textContent = titles[routeKey] || 'Dashboard';

  try {
    switch (routeKey) {
      case 'overview': return await viewOverview(view);
      case 'clans': return await viewClans(view);
      case 'players': return await viewPlayers(view, { tag: params.get('tag') });
      case 'compare': return await viewCompare(view);
      case 'wars': return await viewWars(view);
      case 'cwl': return await viewCwl(view);
      case 'joinleave': return await viewJoinLeave(view);
      case 'rankings': return await viewRankings(view);
      case 'gamedata': return await viewGameData(view);
      case 'gamecompare': return await viewGameCompare(view);
      case 'admin': return await viewAdmin(view);
      default: return await viewOverview(view);
    }
  } catch (err) {
    view.innerHTML = '';
    view.appendChild(el('div', { class: 'error-box' }, err.message));
  }
}

// ─────────────────────────────────────────────────────────────────────────────
//  GLOBAL HANDLERS + BOOT
// ─────────────────────────────────────────────────────────────────────────────
window.addEventListener('hashchange', renderRoute);
window.addEventListener('error', (e) => console.error('[window error]', e.message));
window.addEventListener('unhandledrejection', (e) => console.error('[unhandled rejection]', e.reason));

// Sidebar toggle
$('#hamburger').addEventListener('click', () => {
  const sb = $('#sidebar');
  sb.classList.toggle('open');
  const bd = $('#drawerBackdrop');
  if (sb.classList.contains('open')) { bd.style.display = 'block'; bd.classList.remove('hidden'); }
  else { bd.style.display = 'none'; bd.classList.add('hidden'); }
});
$('#drawerBackdrop').addEventListener('click', () => {
  $('#sidebar').classList.remove('open');
  $('#drawerBackdrop').style.display = 'none';
  $('#drawerBackdrop').classList.add('hidden');
});
$$('.nav-item').forEach(a => a.addEventListener('click', () => {
  if (window.innerWidth <= 1024) {
    $('#sidebar').classList.remove('open');
    $('#drawerBackdrop').style.display = 'none';
    $('#drawerBackdrop').classList.add('hidden');
  }
}));

// Bell
$('#bellBtn').addEventListener('click', toggleNotifications);

// Link account
$('#linkBtn').addEventListener('click', openLinkModal);

// Logo fallback
(function () {
  const img = $('#sidebarLogo');
  if (!img) return;
  img.addEventListener('error', () => {
    img.classList.add('hidden');
    $('#brandFallback').classList.remove('hidden');
    $('#brandName').classList.add('hidden');
  });
})();

// Boot: restore session, handle OAuth hash, load data
(async function boot() {
  // handle #auth_code=<code> or #auth_error=<msg>
  const hash = window.location.hash;
  if (hash.startsWith('#auth_code=')) {
    const code = decodeURIComponent(hash.slice('#auth_code='.length));
    await handleAuthCode(code);
  } else if (hash.startsWith('#auth_error=')) {
    const msg = decodeURIComponent(hash.slice('#auth_error='.length));
    history.replaceState(null, '', window.location.pathname + '#/overview');
    setTimeout(() => toast(msg, 'error'), 300);
  }

  // restore token
  const saved = store.get('yb_token');
  if (saved) {
    state.token = saved;
    const adminTok = store.get('yb_admin_token');
    if (adminTok) state.adminToken = adminTok;
    await refreshSession();
  }

  renderSidebarUser();
  await refreshAnnouncements();
  renderRoute();
})();
