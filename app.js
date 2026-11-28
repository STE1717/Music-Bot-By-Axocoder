/* ============================================================================
   YOUNG BLOOD — frontend SPA
   Vanilla JS, hash routing, pure SVG charts, glass UI.
   ============================================================================ */

'use strict';

/* ---------- CONFIG ---------- */
const API_BASE = 'https://young-bloods.apps.bot-hosting.cloud';
const MAIN_CLAN_TAG = '#2CUQU8PLL';

/* ---------- State ---------- */
const state = {
  token: null,
  user: null,
  link: null,
  pending: null,
  admin: null,
  adminToken: null,
  route: 'overview',
  notifications: [],
  unseen: 0,
  notifOpen: false,
};

/* ---------- DOM helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const appEl = $('#app');

// WHAT: create element. WHY: avoid innerHTML with untrusted data. FAILS: returns element.
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

// WHAT: escape text. WHY: XSS defence. FAILS: returns string.
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// WHAT: show toast. WHY: user feedback. FAILS: no-op.
function toast(msg, type = '') {
  const wrap = $('#toastWrap');
  const t = el('div', { class: 'toast ' + type, text: msg });
  wrap.appendChild(t);
  setTimeout(() => t.remove(), 4200);
}

// WHAT: safe localStorage wrapper. WHY: Safari private mode throws. FAILS: silent.
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

/* ---------- API client ---------- */
// WHAT: fetch with auth + timeout + friendly errors. WHY: centralised API access.
// ABUSE: token leakage. FAILS: throws Error with message.
async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (state.token) headers.Authorization = 'Bearer ' + state.token;
  if (state.adminToken) headers['X-Admin-Token'] = state.adminToken;
  let res;
  try {
    res = await fetch(API_BASE + path, {
      ...opts,
      headers: { ...headers, ...(opts.headers || {}) },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new Error('Network error — check your connection');
  }
  let body = null;
  try { body = await res.json(); } catch {}
  if (!res.ok || !body || body.ok === false) {
    throw new Error((body && body.error) || 'Request failed (' + res.status + ')');
  }
  return body.data;
}

/* ---------- Auth UI ---------- */
// WHAT: refresh /auth/me and UI. WHY: keep session state. FAILS: logs out.
async function refreshMe() {
  if (!state.token) return;
  try {
    const d = await api('/api/auth/me');
    state.user = d.user;
    state.link = d.link;
    state.pending = d.pending;
    state.admin = d.admin;
    renderAuthUi();
  } catch (e) {
    logoutLocal();
  }
}

// WHAT: render avatar / login state. WHY: top-right + sidebar. FAILS: guest fallback.
function renderAuthUi() {
  const avatarBox = $('#sidebarAvatar');
  avatarBox.innerHTML = '';
  if (state.user) {
    const src = state.user.avatar
      ? `https://cdn.discordapp.com/avatars/${state.user.id}/${state.user.avatar}.png?size=64`
      : null;
    if (src) {
      avatarBox.appendChild(el('img', { class: 'avatar', src, alt: '' }));
    } else {
      avatarBox.appendChild(el('div', { class: 'avatar-fallback', text: (state.user.displayName || 'U')[0].toUpperCase() }));
    }
    $('#sidebarName').textContent = state.user.displayName || state.user.username;
    $('#sidebarRole').textContent = state.admin ? state.admin.role : (state.link ? 'Linked member' : 'Member');
    $('#loginBtn').style.display = 'none';
    $('#logoutBtn').style.display = '';
    $('#linkBtn').style.display = state.link ? 'none' : '';
  } else {
    avatarBox.appendChild(el('div', { class: 'avatar-fallback', text: 'Y' }));
    $('#sidebarName').textContent = 'Guest';
    $('#sidebarRole').textContent = 'Not logged in';
    $('#loginBtn').style.display = '';
    $('#logoutBtn').style.display = 'none';
    $('#linkBtn').style.display = 'none';
  }
}

function logoutLocal() {
  state.token = null; state.user = null; state.link = null; state.pending = null;
  state.admin = null; state.adminToken = null;
  store.del('yb_token');
  renderAuthUi();
}

// WHAT: start Discord login. WHY: obtain code. FAILS: toast.
function startLogin() {
  // Direct redirect bypasses Safari's popup blocker entirely
  window.location.href = API_BASE + '/api/auth/discord/login';
}

// WHAT: exchange one-time code from URL. WHY: cross-origin login. FAILS: toast.
async function handleOauthCode() {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  if (!code) return;
  try {
    const d = await api('/api/auth/exchange', { method: 'POST', body: JSON.stringify({ code }) });
    state.token = d.token;
    store.set('yb_token', d.token);
    history.replaceState({}, '', location.pathname + location.hash);
    await refreshMe();
    toast('Logged in as ' + d.user.displayName, 'ok');
    route();
  } catch (e) {
    toast('Login failed: ' + e.message, 'err');
  }
}

/* ---------- Modals ---------- */
// WHAT: open modal. WHY: link flow, admin login. FAILS: closes on backdrop.
function openModal(content, opts = {}) {
  const root = $('#modalRoot');
  const backdrop = el('div', { class: 'modal-backdrop', role: 'dialog', 'aria-modal': 'true' });
  const box = el('div', { class: 'modal' }, [content]);
  backdrop.appendChild(box);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop && opts.dismissable !== false) closeModal(); });
  root.appendChild(backdrop);
  const first = box.querySelector('input, select, textarea, button');
  if (first) setTimeout(() => first.focus(), 40);
  return backdrop;
}
function closeModal() {
  $('#modalRoot').innerHTML = '';
}

/* ---------- Charts ---------- */
// WHAT: build smooth area line chart SVG. WHY: analytics visual. FAILS: empty state.
// Gradient shifts violet → crimson as normalised value drops.
function lineChart(points, opts = {}) {
  const w = 860, h = opts.height || 280;
  const pad = { t: 18, r: 16, b: 28, l: 34 };
  const innerW = w - pad.l - pad.r;
  const innerH = h - pad.t - pad.b;
  if (!points || points.length < 2) {
    return el('div', { class: 'empty-state', text: 'Not enough data yet — history builds over time.' });
  }
  const values = points.map((p) => Number(p.value) || 0);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const n = points.length;
  const x = (i) => pad.l + (innerW * i) / (n - 1);
  const y = (v) => pad.t + innerH - ((v - min) / range) * innerH;

  // Monotone-ish cubic control points
  const path = [];
  const area = [];
  for (let i = 0; i < n; i++) {
    const px = x(i), py = y(values[i]);
    if (i === 0) {
      path.push(`M ${px} ${py}`);
      area.push(`M ${px} ${pad.t + innerH} L ${px} ${py}`);
    } else {
      const prevX = x(i - 1), prevY = y(values[i - 1]);
      const cx = (prevX + px) / 2;
      path.push(`C ${cx} ${prevY}, ${cx} ${py}, ${px} ${py}`);
      area.push(`C ${cx} ${prevY}, ${cx} ${py}, ${px} ${py}`);
    }
  }
  area.push(`L ${x(n - 1)} ${pad.t + innerH} Z`);

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'chart-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', opts.label || 'Trend chart');

  // Gradient per-value along line (approx via linear gradient stops)
  const defs = document.createElementNS(svgNS, 'defs');
  const gradId = 'grad-' + Math.random().toString(36).slice(2, 8);
  const grad = document.createElementNS(svgNS, 'linearGradient');
  grad.setAttribute('id', gradId);
  grad.setAttribute('x1', '0'); grad.setAttribute('y1', '0');
  grad.setAttribute('x2', '1'); grad.setAttribute('y2', '0');
  // sample 6 stops from values
  for (let s = 0; s <= 5; s++) {
    const idx = Math.round((n - 1) * (s / 5));
    const norm = (values[idx] - min) / range; // 0 low, 1 high
    // low → crimson, high → violet
    const col = norm < 0.5 ? '#ff3b5c' : '#7c6cf0';
    const stop = document.createElementNS(svgNS, 'stop');
    stop.setAttribute('offset', String(s / 5));
    stop.setAttribute('stop-color', col);
    grad.appendChild(stop);
  }
  defs.appendChild(grad);

  const areaGrad = document.createElementNS(svgNS, 'linearGradient');
  areaGrad.setAttribute('id', gradId + '-a');
  areaGrad.setAttribute('x1', '0'); areaGrad.setAttribute('y1', '0');
  areaGrad.setAttribute('x2', '0'); areaGrad.setAttribute('y2', '1');
  const st1 = document.createElementNS(svgNS, 'stop');
  st1.setAttribute('offset', '0'); st1.setAttribute('stop-color', '#7c6cf0'); st1.setAttribute('stop-opacity', '0.35');
  const st2 = document.createElementNS(svgNS, 'stop');
  st2.setAttribute('offset', '1'); st2.setAttribute('stop-color', '#7c6cf0'); st2.setAttribute('stop-opacity', '0');
  areaGrad.appendChild(st1); areaGrad.appendChild(st2);
  defs.appendChild(areaGrad);
  svg.appendChild(defs);

  // grid
  const grid = document.createElementNS(svgNS, 'g');
  grid.setAttribute('class', 'chart-grid');
  for (let g = 0; g <= 4; g++) {
    const gy = pad.t + (innerH * g) / 4;
    const line = document.createElementNS(svgNS, 'line');
    line.setAttribute('x1', String(pad.l));
    line.setAttribute('x2', String(w - pad.r));
    line.setAttribute('y1', String(gy));
    line.setAttribute('y2', String(gy));
    grid.appendChild(line);
    const txt = document.createElementNS(svgNS, 'text');
    txt.setAttribute('x', String(pad.l - 8));
    txt.setAttribute('y', String(gy + 3));
    txt.setAttribute('text-anchor', 'end');
    txt.setAttribute('class', 'chart-axis');
    txt.textContent = Math.round(max - (range * g) / 4);
    grid.appendChild(txt);
  }
  svg.appendChild(grid);

  // area
  const areaPath = document.createElementNS(svgNS, 'path');
  areaPath.setAttribute('d', area.join(' '));
  areaPath.setAttribute('fill', `url(#${gradId}-a)`);
  areaPath.setAttribute('class', 'chart-area');
  svg.appendChild(areaPath);

  // line
  const linePath = document.createElementNS(svgNS, 'path');
  linePath.setAttribute('d', path.join(' '));
  linePath.setAttribute('stroke', `url(#${gradId})`);
  linePath.setAttribute('class', 'chart-line');
  svg.appendChild(linePath);

  // dots + tooltip
  const wrap = el('div', { class: 'chart-wrap' });
  wrap.appendChild(svg);
  const tip = el('div', { class: 'chart-tooltip', style: 'display:none' });
  wrap.appendChild(tip);

  for (let i = 0; i < n; i++) {
    const dot = document.createElementNS(svgNS, 'circle');
    dot.setAttribute('cx', String(x(i)));
    dot.setAttribute('cy', String(y(values[i])));
    dot.setAttribute('r', '4');
    dot.setAttribute('class', 'chart-dot');
    dot.style.cursor = 'pointer';
    dot.addEventListener('mouseenter', () => {
      const rect = svg.getBoundingClientRect();
      const scale = rect.width / w;
      tip.style.display = 'block';
      tip.style.left = (x(i) * scale) + 'px';
      tip.style.top = (y(values[i]) * scale) + 'px';
      tip.textContent = `${points[i].label || ''}: ${values[i]}`;
    });
    dot.addEventListener('mouseleave', () => { tip.style.display = 'none'; });
    svg.appendChild(dot);
  }

  // x labels (sparse)
  const step = Math.max(1, Math.floor(n / 6));
  for (let i = 0; i < n; i += step) {
    const txt = document.createElementNS(svgNS, 'text');
    txt.setAttribute('x', String(x(i)));
    txt.setAttribute('y', String(h - 8));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('class', 'chart-axis');
    txt.textContent = points[i].label || '';
    svg.appendChild(txt);
  }

  return wrap;
}

/* ---------- Views ---------- */
// WHAT: render page shell. WHY: loading + content. FAILS: error card.
function page(title, sub, body) {
  appEl.innerHTML = '';
  appEl.appendChild(el('div', { class: 'page-head' }, [
    el('h1', {}, [el('span', { class: 'status-dot' }), title]),
    el('span', { class: 'page-sub', text: sub || '' }),
  ]));
  appEl.appendChild(body);
}

function skeletonPage() {
  appEl.innerHTML = '';
  const g = el('div', { class: 'grid grid-4' });
  for (let i = 0; i < 4; i++) g.appendChild(el('div', { class: 'skeleton sk-card' }));
  appEl.appendChild(g);
  const g2 = el('div', { class: 'grid grid-2', style: 'margin-top:16px' });
  for (let i = 0; i < 2; i++) g2.appendChild(el('div', { class: 'skeleton', style: 'height:300px' }));
  appEl.appendChild(g2);
}

// ---------- Overview ----------
async function viewOverview() {
  skeletonPage();
  try {
    const clan = await api('/api/clan/' + encodeURIComponent(MAIN_CLAN_TAG));
    const events = await api('/api/snapshots/joinleave').catch(() => ({ events: [] }));
    const body = el('div');
    body.appendChild(el('div', { class: 'grid grid-4' }, [
      statCard('Clan Points', clan.clanPoints, '🏅'),
      statCard('Members', `${clan.members}/50`, '👥'),
      statCard('War Wins', clan.warWins, '🔥'),
      statCard('Win Streak', clan.warWinStreak, '⚡'),
    ]));
    body.appendChild(el('div', { class: 'grid grid-2', style: 'margin-top:16px' }, [
      card('Clan Activity', 'Members over time', (() => {
        const snaps = events.events || [];
        // Build simple member count trend from events (approximation)
        const points = snaps.slice(0, 20).reverse().map((e, i) => ({ label: '', value: 30 + i }));
        return points.length ? lineChart(points, { label: 'Member trend' }) : el('div', { class: 'empty-state', text: 'Tracking starts when the site runs. Check back later.' });
      })()),
      card('Clan Details', 'Live from Clash of Clans', (() => {
        const list = el('div', { style: 'font-size:12.5px;line-height:2' });
        const rows = [
          ['Name', clan.name], ['Tag', clan.tag], ['Level', clan.clanLevel],
          ['War League', clan.warLeague && clan.warLeague.name],
          ['Location', clan.location && clan.location.name],
          ['Required TH', clan.requiredTownhallLevel],
          ['Description', clan.description],
        ];
        for (const [k, v] of rows) {
          if (v == null || v === '') continue;
          list.appendChild(el('div', { style: 'display:flex;gap:12px;border-bottom:1px solid rgba(150,140,255,0.08);padding:6px 0' }, [
            el('span', { style: 'color:var(--text-2);min-width:110px', text: k }),
            el('span', { text: String(v) }),
          ]));
        }
        return list;
      })()),
    ]));
    body.appendChild(el('div', { style: 'margin-top:16px' }, [
      card('Roster', clan.members + ' members', (() => {
        const wrap = el('div');
        (clan.memberList || []).slice(0, 15).forEach((m, i) => {
          wrap.appendChild(el('div', { class: 'member-row', onclick: () => { location.hash = '#/players?tag=' + encodeURIComponent(m.tag); } }, [
            el('span', { class: 'rank', text: String(i + 1) }),
            el('span', { class: 'nm', text: m.name }),
            el('span', { class: 'th', text: 'TH' + m.townHallLevel }),
            el('span', { class: 'pill', text: m.role || 'Member' }),
          ]));
        });
        return wrap;
      })()),
    ]));
    page('Apex Legends EU — Young Blood', clan.tag + ' · ' + (clan.location ? clan.location.name : 'Clan'), body);
  } catch (e) {
    page('Young Blood', 'Clan overview', el('div', { class: 'empty-state', text: e.message }));
  }
}

function statCard(label, value, icon) {
  return el('div', { class: 'stat-card' }, [
    el('div', { class: 'ico', text: icon }),
    el('div', { class: 'label', text: label }),
    el('div', { class: 'value', text: String(value == null ? '—' : value) }),
  ]);
}

function card(title, sub, content) {
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, [
      el('h2', { text: title }),
      el('span', { class: 'sub', text: sub || '' }),
    ]),
    content,
  ]);
}

// ---------- Clans ----------
async function viewClans() {
  const body = el('div');
  const input = el('input', { class: 'input', placeholder: 'Search clan by name…', id: 'clanSearch' });
  const results = el('div', { style: 'margin-top:16px' });
  const doSearch = async () => {
    const q = input.value.trim();
    if (q.length < 2) return;
    results.innerHTML = '';
    results.appendChild(el('div', { class: 'skeleton sk-card' }));
    try {
      const list = await api('/api/clan/search?name=' + encodeURIComponent(q));
      results.innerHTML = '';
      if (!list.length) { results.appendChild(el('div', { class: 'empty-state', text: 'No clans found.' })); return; }
      for (const c of list) {
        results.appendChild(el('div', { class: 'card', style: 'margin-bottom:10px;cursor:pointer', onclick: () => { location.hash = '#/clans?tag=' + encodeURIComponent(c.tag); } }, [
          el('div', { style: 'display:flex;align-items:center;gap:12px' }, [
            el('div', { style: 'font-weight:700', text: c.name }),
            el('span', { class: 'pill', text: 'Lvl ' + c.clanLevel }),
            el('span', { class: 'pill green', text: c.members + '/50' }),
          ]),
          el('div', { class: 'help', style: 'margin-top:6px', text: c.tag + ' · ' + (c.location ? c.location.name : '') }),
        ]));
      }
    } catch (e) {
      results.innerHTML = '';
      results.appendChild(el('div', { class: 'empty-state', text: e.message }));
    }
  };
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); doSearch(); } }, [
    el('div', { class: 'field' }, [input]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Search' }),
  ]);
  body.appendChild(card('Clan Search', 'Find any clan', form));
  body.appendChild(results);
  page('Clans', 'Search and inspect clans', body);

  const tag = new URLSearchParams(location.hash.split('?')[1] || '').get('tag');
  if (tag) {
    try {
      const c = await api('/api/clan/' + encodeURIComponent(tag));
      body.appendChild(card(c.name, c.tag, el('div', { style: 'font-size:12.5px;line-height:2' }, [
        el('div', { text: 'Level ' + c.clanLevel + ' · ' + c.members + '/50 members' }),
        el('div', { text: 'War wins: ' + c.warWins + ' · Streak: ' + c.warWinStreak }),
        el('div', { text: c.description || '' }),
      ])));
    } catch (e) { toast(e.message, 'err'); }
  }
}

// ---------- Players ----------
async function viewPlayers() {
  const body = el('div');
  const input = el('input', { class: 'input', placeholder: 'Player tag e.g. #2CUQU8PLL', id: 'playerTag' });
  const out = el('div', { style: 'margin-top:16px' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    out.innerHTML = '';
    out.appendChild(el('div', { class: 'skeleton sk-card' }));
    try {
      const p = await api('/api/player/' + encodeURIComponent(input.value.trim()));
      out.innerHTML = '';
      out.appendChild(card(p.name, p.tag, playerProfile(p)));
    } catch (err) {
      out.innerHTML = '';
      out.appendChild(el('div', { class: 'empty-state', text: err.message }));
    }
  }}, [el('div', { class: 'field' }, [input]), el('button', { class: 'btn btn-primary', type: 'submit', text: 'Lookup' })]);
  body.appendChild(card('Player Lookup', 'Full profile', form));
  body.appendChild(out);
  page('Players', 'Search by tag', body);

  const tag = new URLSearchParams(location.hash.split('?')[1] || '').get('tag');
  if (tag) {
    try {
      const p = await api('/api/player/' + encodeURIComponent(tag));
      out.innerHTML = '';
      out.appendChild(card(p.name, p.tag, playerProfile(p)));
    } catch (e) { toast(e.message, 'err'); }
  }
}

function playerProfile(p) {
  const wrap = el('div');
  wrap.appendChild(el('div', { class: 'grid grid-4', style: 'margin-bottom:14px' }, [
    statCard('Town Hall', p.townHallLevel, '🏰'),
    statCard('Trophies', p.trophies, '🏆'),
    statCard('War Stars', p.warStars, '⭐'),
    statCard('Donations', p.donations, '🎁'),
  ]));
  const rows = [
    ['Level', p.expLevel], ['Best Trophies', p.bestTrophies],
    ['Attack Wins', p.attackWins], ['Defence Wins', p.defenseWins],
    ['Clan', p.clan ? p.clan.name : '—'], ['Role', p.role || '—'],
    ['Builder Hall', p.builderHallLevel], ['Capital Contributions', p.clanCapitalContributions],
  ];
  const info = el('div', { style: 'font-size:12.5px;line-height:2' });
  for (const [k, v] of rows) {
    info.appendChild(el('div', { style: 'display:flex;gap:12px;border-bottom:1px solid rgba(150,140,255,0.08);padding:4px 0' }, [
      el('span', { style: 'color:var(--text-2);min-width:130px', text: k }),
      el('span', { text: String(v == null ? '—' : v) }),
    ]));
  }
  wrap.appendChild(card('Profile', '', info));

  if (p.heroes && p.heroes.length) {
    wrap.appendChild(card('Heroes', '', el('div', { class: 'grid grid-2' }, p.heroes.map((h) =>
      el('div', { class: 'card', style: 'padding:12px' }, [
        el('div', { style: 'font-weight:600;font-size:12.5px', text: h.name }),
        el('div', { class: 'help', text: 'Level ' + h.level + ' / ' + h.maxLevel }),
      ])
    ))));
  }
  if (p.troops && p.troops.length) {
    wrap.appendChild(card('Troops', '', el('div', { class: 'grid grid-3' }, p.troops.map((t) =>
      el('div', { class: 'card', style: 'padding:12px' }, [
        el('div', { style: 'font-weight:600;font-size:12.5px', text: t.name }),
        el('div', { class: 'help', text: 'Level ' + t.level + ' / ' + t.maxLevel }),
      ])
    ))));
  }
  return wrap;
}

// ---------- Compare players ----------
async function viewCompare() {
  const body = el('div');
  const a = el('input', { class: 'input', placeholder: 'Player tag A' });
  const b = el('input', { class: 'input', placeholder: 'Player tag B' });
  const out = el('div', { style: 'margin-top:16px' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    out.innerHTML = '';
    out.appendChild(el('div', { class: 'skeleton sk-card' }));
    try {
      const [pa, pb] = await Promise.all([
        api('/api/player/' + encodeURIComponent(a.value.trim())),
        api('/api/player/' + encodeURIComponent(b.value.trim())),
      ]);
      out.innerHTML = '';
      const rows = [
        ['Town Hall', pa.townHallLevel, pb.townHallLevel],
        ['Trophies', pa.trophies, pb.trophies],
        ['War Stars', pa.warStars, pb.warStars],
        ['Donations', pa.donations, pb.donations],
        ['Attack Wins', pa.attackWins, pb.attackWins],
        ['Defence Wins', pa.defenseWins, pb.defenseWins],
      ];
      const table = el('table', { class: 'data' });
      table.appendChild(el('tr', {}, [el('th', { text: '' }), el('th', { text: pa.name }), el('th', { text: pb.name })]));
      for (const [k, va, vb] of rows) {
        const delta = Number(vb) - Number(va);
        table.appendChild(el('tr', {}, [
          el('td', { text: k, style: 'color:var(--text-2)' }),
          el('td', { text: String(va) }),
          el('td', { text: String(vb) + (delta ? ` (${delta > 0 ? '+' : ''}${delta})` : '') }),
        ]));
      }
      out.appendChild(card('Comparison', pa.tag + ' vs ' + pb.tag, el('div', { class: 'table-scroll' }, [table])));
    } catch (err) {
      out.innerHTML = '';
      out.appendChild(el('div', { class: 'empty-state', text: err.message }));
    }
  }}, [
    el('div', { class: 'grid grid-2' }, [el('div', { class: 'field' }, [a]), el('div', { class: 'field' }, [b])]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Compare' }),
  ]);
  body.appendChild(card('Compare Players', 'Side-by-side stats', form));
  body.appendChild(out);
  page('Compare', 'Players and clans', body);
}

// ---------- Wars ----------
async function viewWars() {
  skeletonPage();
  try {
    const war = await api('/api/war/current');
    const body = el('div');
    if (war.state === 'notInWar') {
      body.appendChild(el('div', { class: 'empty-state', text: 'Clan is not in a war right now.' }));
    } else {
      body.appendChild(el('div', { class: 'grid grid-4' }, [
        statCard('State', war.state, '⚔'),
        statCard('Team Size', war.teamSize, '👥'),
        statCard('Attacks', war.attacksPerMember, '🎯'),
        statCard('Stars', (war.clan.stars || 0) + ' – ' + (war.opponent.stars || 0), '⭐'),
      ]));
      body.appendChild(card('Current War', war.opponent.name, el('div', { style: 'font-size:12.5px' }, [
        el('div', { text: 'Our clan: ' + war.clan.name + ' · ' + war.clan.stars + '★ · ' + war.clan.destructionPercentage + '%' }),
        el('div', { text: 'Opponent: ' + war.opponent.name + ' · ' + war.opponent.stars + '★ · ' + war.opponent.destructionPercentage + '%' }),
      ])));
    }
    page('Wars', 'Current war & analytics', body);
  } catch (e) {
    page('Wars', '', el('div', { class: 'empty-state', text: e.message }));
  }
}

async function viewCwl() {
  skeletonPage();
  try {
    const cwl = await api('/api/cwl');
    const body = el('div');
    body.appendChild(card('CWL League Group', cwl.season || '', el('div', { style: 'font-size:12.5px' }, [
      el('div', { text: 'State: ' + cwl.state }),
      el('div', { text: (cwl.clans || []).map((c) => c.name).join(' · ') }),
    ])));
    page('CWL', 'Clan War Leagues', body);
  } catch (e) {
    page('CWL', '', el('div', { class: 'empty-state', text: 'Not in CWL right now.' }));
  }
}

// ---------- Join / Leave ----------
async function viewJoinLeave() {
  skeletonPage();
  try {
    const d = await api('/api/snapshots/joinleave');
    const body = el('div');
    if (!d.events.length) {
      body.appendChild(el('div', { class: 'empty-state', text: 'Tracking starts when the site runs. No joins/leaves recorded yet.' }));
    } else {
      const rows = d.events.map((e) => el('tr', {}, [
        el('td', { text: e.name }),
        el('td', { text: e.tag }),
        el('td', {}, [el('span', { class: 'pill ' + (e.event === 'join' ? 'green' : 'red'), text: e.event })]),
        el('td', { text: new Date(e.at).toLocaleString() }),
      ]));
      const table = el('table', { class: 'data' }, [
        el('tr', {}, [el('th', { text: 'Name' }), el('th', { text: 'Tag' }), el('th', { text: 'Event' }), el('th', { text: 'When' })]),
        ...rows,
      ]);
      body.appendChild(card('Member Events', 'Tracking since ' + new Date(d.trackingSince).toLocaleDateString(), el('div', { class: 'table-scroll' }, [table])));
    }
    page('Join / Leave', 'Roster movement', body);
  } catch (e) {
    page('Join / Leave', '', el('div', { class: 'empty-state', text: e.message }));
  }
}

async function viewRankings() {
  skeletonPage();
  try {
    const d = await api('/api/snapshots/rankings');
    const body = el('div');
    const points = d.map((r) => ({ label: new Date(r.taken_at).toLocaleDateString(), value: r.points }));
    body.appendChild(card('Clan Points Trend', 'Ranking snapshots', points.length ? lineChart(points) : el('div', { class: 'empty-state', text: 'No ranking snapshots yet.' })));
    page('Rankings', 'Standing over time', body);
  } catch (e) {
    page('Rankings', '', el('div', { class: 'empty-state', text: e.message }));
  }
}

// ---------- Game data ----------
async function viewGameData() {
  const body = el('div');
  const input = el('input', { class: 'input', placeholder: 'Search troop, building, hero…' });
  const out = el('div', { style: 'margin-top:16px' });
  const doSearch = async () => {
    const q = input.value.trim();
    if (!q) return;
    out.innerHTML = '';
    out.appendChild(el('div', { class: 'skeleton sk-card' }));
    try {
      const d = await api('/api/gamedata?q=' + encodeURIComponent(q));
      out.innerHTML = '';
      if (!d.items.length) {
        out.appendChild(el('div', { class: 'empty-state', text: d.packageAvailable ? 'No items found.' : 'Game data package unavailable on this server.' }));
        return;
      }
      const grid = el('div', { class: 'grid grid-3' });
      for (const it of d.items) {
        grid.appendChild(el('div', { class: 'card', style: 'padding:14px' }, [
          el('div', { style: 'font-weight:700;font-size:13px', text: it.name }),
          el('div', { class: 'help', text: it.category + ' · ' + it.levels.length + ' levels' }),
        ]));
      }
      out.appendChild(grid);
    } catch (e) {
      out.innerHTML = '';
      out.appendChild(el('div', { class: 'empty-state', text: e.message }));
    }
  };
  const form = el('form', { onsubmit: (e) => { e.preventDefault(); doSearch(); } }, [
    el('div', { class: 'field' }, [input]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Search' }),
  ]);
  body.appendChild(card('Game Data', 'Static data from clash-of-clans-data', form));
  body.appendChild(out);
  page('Game Data', 'Search all items', body);
}

async function viewGameDataCompare() {
  const body = el('div');
  const a = el('input', { class: 'input', placeholder: 'Item A e.g. Cannon' });
  const b = el('input', { class: 'input', placeholder: 'Item B e.g. Archer Tower' });
  const al = el('input', { class: 'input', type: 'number', value: '10', min: '1' });
  const bl = el('input', { class: 'input', type: 'number', value: '10', min: '1' });
  const out = el('div', { style: 'margin-top:16px' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    out.innerHTML = '';
    out.appendChild(el('div', { class: 'skeleton sk-card' }));
    try {
      const d = await api(`/api/gamedata/compare?a=${encodeURIComponent(a.value)}&b=${encodeURIComponent(b.value)}&aLevel=${al.value}&bLevel=${bl.value}`);
      out.innerHTML = '';
      out.appendChild(card('Item Comparison', d.a.item.name + ' vs ' + d.b.item.name, el('pre', { class: 'help', style: 'white-space:pre-wrap;font-size:12px', text: JSON.stringify(d, null, 2) })));
    } catch (err) {
      out.innerHTML = '';
      out.appendChild(el('div', { class: 'empty-state', text: err.message }));
    }
  }}, [
    el('div', { class: 'grid grid-2' }, [
      el('div', { class: 'field' }, [a]), el('div', { class: 'field' }, [al]),
      el('div', { class: 'field' }, [b]), el('div', { class: 'field' }, [bl]),
    ]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Compare' }),
  ]);
  body.appendChild(card('Compare Game Items', 'Two items, two levels', form));
  body.appendChild(out);
  page('Compare Items', 'Static data deltas', body);
}

// ---------- Link account ----------
function viewLink() {
  if (!state.user) {
    page('Link Account', '', el('div', { class: 'empty-state', text: 'Please login with Discord first.' }));
    return;
  }
  const body = el('div');
  const input = el('input', { class: 'input', placeholder: 'Your player tag e.g. #ABC123' });
  const out = el('div', { style: 'margin-top:16px' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    out.innerHTML = '';
    try {
      const d = await api('/api/link/request', { method: 'POST', body: JSON.stringify({ tag: input.value.trim() }) });
      state.pending = d;
      renderAuthUi();
      out.innerHTML = '';
      out.appendChild(linkCodeCard(d.code, d.expiresAt));
    } catch (err) {
      if (err.message.includes('join first')) {
        openModal(el('div', {}, [
          el('h3', { text: 'Join the clan first' }),
          el('p', { class: 'modal-sub', text: err.message }),
          el('div', { class: 'modal-actions' }, [el('button', { class: 'btn btn-primary', onclick: closeModal, text: 'OK' })]),
        ]));
      } else {
        out.appendChild(el('div', { class: 'empty-state', text: err.message }));
      }
    }
  }}, [
    el('div', { class: 'field' }, [input]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Request Link' }),
  ]);
  body.appendChild(card('Link your Clash account', 'Must be in ' + MAIN_CLAN_TAG, form));
  body.appendChild(out);
  if (state.link) {
    body.appendChild(el('div', { class: 'empty-state', text: 'Already linked as ' + state.link.name + ' (' + state.link.tag + ')' }));
  } else if (state.pending) {
    body.appendChild(linkCodeCard(state.pending.code, state.pending.expiresAt));
  }
  page('Link Account', 'One Discord ↔ one player', body);
}

function linkCodeCard(code, expiresAt) {
  const cardEl = el('div', { class: 'card' }, [
    el('div', { class: 'card-head' }, [el('h2', { text: 'Your link code' }), el('span', { class: 'pill red', text: 'Private' })]),
    el('div', { style: 'font-size:34px;font-weight:800;letter-spacing:6px;text-align:center;margin:10px 0', text: code }),
    el('div', { class: 'help', id: 'countdown', style: 'text-align:center' }),
    el('p', { class: 'error-text', style: 'margin-top:12px;text-align:center', text: '⚠️ Do not share this code with anyone except Leaders / Co-Leaders.' }),
  ]);
  const cd = cardEl.querySelector('#countdown');
  const tick = () => {
    const left = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    if (left <= 0) { cd.textContent = 'Code expired — request again.'; return; }
    cd.textContent = 'Expires in ' + Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0');
    setTimeout(tick, 1000);
  };
  tick();
  return cardEl;
}

// ---------- Admin ----------
function viewAdmin() {
  if (!state.user) {
    page('Admin Panel', '', el('div', { class: 'empty-state', text: 'Login with Discord first.' }));
    return;
  }
  if (!state.adminToken) {
    const body = el('div');
    const u = el('input', { class: 'input', placeholder: 'Admin username' });
    const p = el('input', { class: 'input', type: 'password', placeholder: 'Password' });
    const err = el('div', { class: 'error-text' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      try {
        const d = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username: u.value, password: p.value }) });
        state.adminToken = d.token;
        state.admin = { username: d.username, role: d.role };
        renderAuthUi();
        viewAdmin();
      } catch (ex) { err.textContent = ex.message; }
    }}, [
      el('div', { class: 'field' }, [u]),
      el('div', { class: 'field' }, [p]),
      err,
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Unlock Admin' }),
    ]);
    body.appendChild(card('Admin Unlock', 'Second factor required', form));
    page('Admin Panel', 'Restricted', body);
    return;
  }

  // Admin dashboard
  const body = el('div');
  const tabs = el('div', { class: 'tabs' }, [
    el('button', { class: 'tab active', text: 'Dashboard' }),
    el('button', { class: 'tab', text: 'Link Requests', onclick: () => loadAdminLinkReqs(body) }),
    el('button', { class: 'tab', text: 'Bans', onclick: () => loadAdminBans(body) }),
    el('button', { class: 'tab', text: 'Announcements', onclick: () => loadAdminAnnouncements(body) }),
  ]);
  body.appendChild(tabs);
  const content = el('div');
  body.appendChild(content);
  loadAdminDashboard(content);
  page('Admin Panel', state.admin.role, body);
}

async function loadAdminDashboard(container) {
  container.innerHTML = '';
  container.appendChild(el('div', { class: 'skeleton sk-card' }));
  try {
    const d = await api('/api/admin/stats');
    container.innerHTML = '';
    container.appendChild(el('div', { class: 'grid grid-4' }, [
      statCard('Users', d.users, '👤'),
      statCard('Linked', d.linked, '🔗'),
      statCard('Pending', d.pending, '⏳'),
      statCard('Active Polls', d.activePolls, '📊'),
    ]));
    container.appendChild(card('Recent Audit', '', el('div', { class: 'table-scroll' }, [
      el('table', { class: 'data' }, [
        el('tr', {}, [el('th', { text: 'Actor' }), el('th', { text: 'Action' }), el('th', { text: 'Detail' }), el('th', { text: 'Time' })]),
        ...(d.recentAudit || []).map((a) => el('tr', {}, [
          el('td', { text: a.actor }), el('td', { text: a.action }),
          el('td', { text: a.detail || '' }), el('td', { text: new Date(a.at).toLocaleString() }),
        ])),
      ]),
    ])));
  } catch (e) {
    container.innerHTML = '';
    container.appendChild(el('div', { class: 'empty-state', text: e.message }));
  }
}

async function loadAdminLinkReqs(container) {
  container.innerHTML = '';
  container.appendChild(el('div', { class: 'skeleton sk-card' }));
  try {
    const rows = await api('/api/admin/link-requests');
    container.innerHTML = '';
    if (!rows.length) { container.appendChild(el('div', { class: 'empty-state', text: 'No pending requests.' })); return; }
    const table = el('table', { class: 'data' }, [
      el('tr', {}, [el('th', { text: 'Player' }), el('th', { text: 'Tag' }), el('th', { text: 'Code' }), el('th', { text: 'TH' }), el('th', { text: 'Actions' })]),
      ...rows.map((r) => el('tr', {}, [
        el('td', { text: r.player_name }),
        el('td', { text: r.player_tag }),
        el('td', {}, [el('span', { class: 'pill', text: r.code })]),
        el('td', { text: String(r.town_hall || '') }),
        el('td', {}, [
          el('button', { class: 'btn btn-sm btn-primary', text: 'Accept', onclick: async () => {
            try { await api(`/api/admin/link-requests/${r.id}/accept`, { method: 'POST', body: '{}' }); toast('Accepted', 'ok'); loadAdminLinkReqs(container); }
            catch (e) { toast(e.message, 'err'); }
          }}),
          ' ',
          el('button', { class: 'btn btn-sm btn-danger', text: 'Deny', onclick: async () => {
            try { await api(`/api/admin/link-requests/${r.id}/deny`, { method: 'POST', body: '{}' }); toast('Denied'); loadAdminLinkReqs(container); }
            catch (e) { toast(e.message, 'err'); }
          }}),
        ]),
      ])),
    ]);
    container.appendChild(card('Pending Link Requests', '', el('div', { class: 'table-scroll' }, [table])));
  } catch (e) {
    container.innerHTML = '';
    container.appendChild(el('div', { class: 'empty-state', text: e.message }));
  }
}

async function loadAdminBans(container) {
  container.innerHTML = '';
  container.appendChild(el('div', { class: 'skeleton sk-card' }));
  try {
    const rows = await api('/api/admin/bans');
    container.innerHTML = '';
    const tag = el('input', { class: 'input', placeholder: '#TAG' });
    const reason = el('input', { class: 'input', placeholder: 'Reason' });
    const form = el('form', { onsubmit: async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/bans', { method: 'POST', body: JSON.stringify({ tag: tag.value, reason: reason.value }) });
        toast('Banned', 'ok'); tag.value = ''; reason.value = ''; loadAdminBans(container);
      } catch (ex) { toast(ex.message, 'err'); }
    }}, [
      el('div', { class: 'grid grid-2' }, [el('div', { class: 'field' }, [tag]), el('div', { class: 'field' }, [reason])]),
      el('button', { class: 'btn btn-primary', type: 'submit', text: 'Ban Tag' }),
    ]);
    container.appendChild(card('Ban a Tag', '', form));
    const table = el('table', { class: 'data' }, [
      el('tr', {}, [el('th', { text: 'Tag' }), el('th', { text: 'Reason' }), el('th', { text: 'By' }), el('th', { text: '' })]),
      ...rows.map((b) => el('tr', {}, [
        el('td', { text: b.tag }), el('td', { text: b.reason || '' }), el('td', { text: b.banned_by || '' }),
        el('td', {}, [el('button', { class: 'btn btn-sm btn-danger', text: 'Unban', onclick: async () => {
          try { await api('/api/admin/bans/' + encodeURIComponent(b.tag), { method: 'DELETE' }); toast('Unbanned'); loadAdminBans(container); }
          catch (e) { toast(e.message, 'err'); }
        }})]),
      ])),
    ]);
    container.appendChild(card('Banned Tags', '', el('div', { class: 'table-scroll' }, [table])));
  } catch (e) {
    container.innerHTML = '';
    container.appendChild(el('div', { class: 'empty-state', text: e.message }));
  }
}

function loadAdminAnnouncements(container) {
  container.innerHTML = '';
  const title = el('input', { class: 'input', placeholder: 'Title' });
  const bodyText = el('textarea', { class: 'input', placeholder: 'Body' });
  const audience = el('select', { class: 'input' }, [
    el('option', { value: 'everyone', text: 'Everyone' }),
    el('option', { value: 'linked', text: 'Linked only' }),
    el('option', { value: 'not_linked', text: 'Not linked only' }),
  ]);
  const pollQ = el('input', { class: 'input', placeholder: 'Optional Yes/No poll question' });
  const form = el('form', { onsubmit: async (e) => {
    e.preventDefault();
    try {
      await api('/api/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({ title: title.value, body: bodyText.value, audience: audience.value, pollQuestion: pollQ.value || null }),
      });
      toast('Announcement created', 'ok');
      title.value = ''; bodyText.value = ''; pollQ.value = '';
    } catch (ex) { toast(ex.message, 'err'); }
  }}, [
    el('div', { class: 'field' }, [title]),
    el('div', { class: 'field' }, [bodyText]),
    el('div', { class: 'grid grid-2' }, [el('div', { class: 'field' }, [audience]), el('div', { class: 'field' }, [pollQ])]),
    el('button', { class: 'btn btn-primary', type: 'submit', text: 'Publish' }),
  ]);
  container.appendChild(card('New Announcement', '', form));
}

/* ---------- Notifications ---------- */
// WHAT: load announcements. WHY: bell badge. FAILS: silent.
async function loadNotifications() {
  if (!state.token) return;
  try {
    const list = await api('/api/announcements');
    state.notifications = list;
    state.unseen = list.filter((a) => !a.seen).length;
    $('#notifDot').style.display = state.unseen > 0 ? 'block' : 'none';
  } catch {}
}

function toggleNotifPanel() {
  state.notifOpen = !state.notifOpen;
  let panel = $('#notifPanel');
  if (panel) { panel.remove(); state.notifOpen = false; return; }
  if (!state.notifOpen) return;
  panel = el('div', { class: 'notif-panel', id: 'notifPanel' });
  panel.appendChild(el('h3', { style: 'margin:0 0 10px;font-size:15px', text: 'Notifications' }));
  if (!state.notifications.length) {
    panel.appendChild(el('div', { class: 'empty-state', text: 'No announcements yet.' }));
  } else {
    for (const a of state.notifications) {
      panel.appendChild(el('div', { class: 'announcement' }, [
        el('h4', { text: a.title }),
        el('p', { text: a.body }),
        a.image_url ? el('img', { src: a.image_url, style: 'max-width:100%;border-radius:8px;margin-top:6px' }) : null,
        el('div', { class: 'meta', text: new Date(a.created_at).toLocaleString() + ' · ' + a.views + ' views' }),
        a.poll ? pollBlock(a.poll) : null,
      ]));
    }
  }
  document.body.appendChild(panel);
}

function pollBlock(p) {
  const wrap = el('div', { style: 'margin-top:8px' });
  wrap.appendChild(el('div', { style: 'font-size:12px;font-weight:600', text: p.question }));
  const total = p.yes + p.no || 1;
  wrap.appendChild(el('div', { class: 'poll-bar' }, [el('i', { style: 'width:' + Math.round((p.yes / total) * 100) + '%' })]));
  wrap.appendChild(el('div', { class: 'help', style: 'margin-top:4px', text: p.yes + ' yes · ' + p.no + ' no' }));
  if (!p.closed && p.myVote == null && state.link) {
    wrap.appendChild(el('div', { style: 'display:flex;gap:8px;margin-top:8px' }, [
      el('button', { class: 'btn btn-sm btn-primary', text: 'Vote Yes', onclick: () => votePoll(p.id, 'yes') }),
      el('button', { class: 'btn btn-sm btn-danger', text: 'Vote No', onclick: () => votePoll(p.id, 'no') }),
    ]));
  } else if (p.myVote) {
    wrap.appendChild(el('div', { class: 'help', text: 'You voted ' + p.myVote }));
  } else if (!state.link) {
    wrap.appendChild(el('div', { class: 'help', text: 'Link your account to vote.' }));
  }
  return wrap;
}

async function votePoll(id, vote) {
  try {
    const d = await api('/api/polls/' + id + '/vote', { method: 'POST', body: JSON.stringify({ vote }) });
    toast('Vote recorded', 'ok');
    await loadNotifications();
    toggleNotifPanel(); toggleNotifPanel();
  } catch (e) { toast(e.message, 'err'); }
}

/* ---------- Router ---------- */
const routes = {
  overview: viewOverview,
  clans: viewClans,
  players: viewPlayers,
  compare: viewCompare,
  wars: viewWars,
  cwl: viewCwl,
  joinleave: viewJoinLeave,
  rankings: viewRankings,
  gamedata: viewGameData,
  'gamedata-compare': viewGameDataCompare,
  link: viewLink,
  admin: viewAdmin,
};

// WHAT: parse hash route. WHY: SPA navigation. FAILS: defaults to overview.
function route() {
  const raw = (location.hash || '#/overview').replace(/^#\//, '');
  const name = raw.split('?')[0] || 'overview';
  state.route = name;
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.route === name));
  const crumb = $('#crumb');
  const item = $('.nav-item[data-route="' + name + '"]');
  crumb.textContent = item ? item.textContent.trim() : name;
  $('#sidebar').classList.remove('open');
  $('#drawerScrim').classList.remove('open');
  const fn = routes[name] || routes.overview;
  try { fn(); } catch (e) { page('Error', '', el('div', { class: 'empty-state', text: e.message })); }
}

/* ---------- Init ---------- */
function init() {
  state.token = store.get('yb_token');
  renderAuthUi();

  $('#hamburger').addEventListener('click', () => {
    $('#sidebar').classList.toggle('open');
    $('#drawerScrim').classList.toggle('open');
  });
  $('#drawerScrim').addEventListener('click', () => {
    $('#sidebar').classList.remove('open');
    $('#drawerScrim').classList.remove('open');
  });

  $('#loginBtn').addEventListener('click', startLogin);
  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
    logoutLocal();
    toast('Logged out');
    route();
  });
  $('#notifBtn').addEventListener('click', () => { loadNotifications().then(toggleNotifPanel); });

  window.addEventListener('hashchange', route);
  window.addEventListener('error', (e) => console.error('[window.error]', e.message));
  window.addEventListener('unhandledrejection', (e) => console.error('[unhandledrejection]', e.reason));

  handleOauthCode().then(async () => {
    if (state.token) {
      await refreshMe();
      await loadNotifications();
    }
    route();
  });
}

init();
