/* StateSync Studio — client
 *
 * Two layers of state:
 *  1. DOCUMENT  — committed, shared dashboards. Field-level registers with HLC timestamps.
 *                 Saved via ops; concurrent edits become conflicts the user resolves.
 *  2. SESSION   — this device's complete working state: route, workflow stage, selection,
 *                 scroll/zoom, UNSAVED drafts, scratch calculations, half-finished actions.
 *                 Captured on every change to localStorage (crash-safe), pushed to the server
 *                 (cross-device), and restorable on any other device.
 */
'use strict';

// ---------------------------------------------------------------- utils
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const uid = () => Math.random().toString(36).slice(2, 8);
function ago(t) {
  if (!t) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}
const clock24 = (t) => new Date(t).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
// Indian number system: lakh (1,00,000) and crore (1,00,00,000)
function money(n) {
  n = +n || 0;
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
const num = (n) => Math.round(+n || 0).toLocaleString('en-IN');

// ---------------------------------------------------------------- identity
const params = new URLSearchParams(location.search);
const WS = (params.get('ws') || 'demo').replace(/[^\w-]/g, '').slice(0, 40) || 'demo';
function guessName() {
  const ua = navigator.userAgent;
  const kind = /iPad|Tablet/i.test(ua) ? 'Tablet' : /Mobi|iPhone|Android/i.test(ua) ? 'Phone' : 'Laptop';
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  return `${kind} (${br})`;
}
const DEV = (() => {
  const as = params.get('as'); // ?as=Laptop A  -> lets one machine simulate several devices
  if (as) return { id: 'dev-' + as.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30), name: as.slice(0, 30) };
  let id = localStorage.getItem('ss.device.id');
  let name = localStorage.getItem('ss.device.name');
  if (!id) { id = 'dev-' + uid(); localStorage.setItem('ss.device.id', id); }
  if (!name) { name = guessName(); localStorage.setItem('ss.device.name', name); }
  return { id, name };
})();

// ---------------------------------------------------------------- local persistence
const K = (k) => `ss.${WS}.${DEV.id}.${k}`;
const store = {
  get(k, d) { try { const v = localStorage.getItem(K(k)); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(K(k), JSON.stringify(v)); } catch { /* quota */ } },
};

// ---------------------------------------------------------------- hybrid logical clock
let clock = store.get('clock', { w: 0, c: 0 });
const fmtTs = (w, c, d) => `${String(w).padStart(15, '0')}:${String(c).padStart(5, '0')}:${d}`;
function tick() {
  const now = Date.now();
  if (now > clock.w) { clock.w = now; clock.c = 0; } else clock.c++;
  store.set('clock', clock);
  return fmtTs(clock.w, clock.c, DEV.id);
}
function observe(ts) {
  if (!ts) return;
  const [w, c] = ts.split(':');
  const W = +w, C = +c;
  if (W > clock.w || (W === clock.w && C > clock.c)) { clock = { w: W, c: C }; store.set('clock', clock); }
}

// ---------------------------------------------------------------- domain constants
const STAGES = [
  { id: 'source', name: 'Data source', sub: 'Pick data and region' },
  { id: 'layout', name: 'Layout', sub: 'Arrange widgets' },
  { id: 'configure', name: 'Configure', sub: 'Metrics and targets' },
  { id: 'publish', name: 'Publish', sub: 'Check and share' },
];
const SOURCES = [
  { id: 'sales', name: 'Sales ledger', desc: 'Orders, GST invoices, zones' },
  { id: 'marketing', name: 'Marketing', desc: 'Campaigns, leads, cost per lead' },
  { id: 'support', name: 'Support desk', desc: 'Tickets, SLAs, CSAT' },
  { id: 'finance', name: 'Accounts', desc: 'Costs, margins, receivables' },
];
const REGIONS = [['north', 'North'], ['south', 'South'], ['east', 'East'], ['west', 'West'], ['central', 'Central'], ['northeast', 'North-East']];
const REGION_OPTS = [['all', 'All India'], ...REGIONS];
const CITIES = ['Mumbai', 'Delhi NCR', 'Bengaluru', 'Hyderabad', 'Chennai', 'Pune', 'Kolkata', 'Ahmedabad'];
const COLORS = ['indigo', 'peacock', 'haldi', 'sindoor', 'leaf', 'slate'];
const TYPES = { kpi: 'KPI', bar: 'Bar chart', line: 'Line chart', table: 'Table' };
const METRICS = { revenue: 'Revenue (₹)', orders: 'Orders', tickets: 'Tickets', churn: 'Churn %' };
const PROP = {
  region: 'region',
  title: 'title', source: 'data source', range: 'date range', refresh: 'refresh', status: 'status', version: 'version',
  type: 'type', color: 'color', x: 'x position', y: 'y position', w: 'width', h: 'height', metric: 'metric', agg: 'aggregation',
  target: 'target', exists: 'existence', publishedAt: 'published at', audience: 'audience', note: 'release note',
};
const COLS = 12, ROWS = 14, CH = 56;
let CW = 80; // column width in px, fitted to the space available each render

// ---------------------------------------------------------------- state
function freshSession() {
  return {
    v: 1, deviceId: DEV.id, deviceName: DEV.name, ts: 0,
    route: { dash: null, stage: 0 },
    stageByDash: {},
    ui: { selected: null, scroll: { canvasTop: 0, canvasLeft: 0, mainTop: 0 }, zoom: 1, inspectorTab: 'widget' },
    drafts: {},                                        // key -> { v, base }   (unsaved work)
    calc: { base: '', growth: '', months: '', tape: [] }, // temporary calculations
    publish: { validated: null, audience: '', note: '' }, // partially completed action
  };
}

let doc = store.get('doc', {});
let S = store.get('session', null);
const bootRestoredLocal = !!(S && S.ts);
if (!S || S.v !== 1) S = freshSession();
S.deviceId = DEV.id; S.deviceName = DEV.name;

let outbox = store.get('outbox', []);
let sessionDirty = store.get('sessionDirty', false);
let sessions = store.get('sessions', {});
let conflicts = store.get('conflicts', []);
let presence = [];
let role = store.get('role', 'editor');
let log = store.get('log', []);
let dismissed = store.get('dismissed', {});
const net = { simOffline: store.get('simOffline', false), connected: false, es: null, lastSync: store.get('lastSync', 0) };
let resumeOffer = null;
let resumeAsModal = !bootRestoredLocal; // a brand-new device gets the big "pick up where you left off" modal
let booting = true;
let handedOff = null;
let showConflicts = false;
let drawerOpen = store.get('drawer', false);
// time machine: every meaningful moment of work, replayable & restorable
let timeline = store.get('timeline', []);
let tmOpen = false;
let previewIdx = null;
// QR hand-off
let qrOpen = false, qrDataUrl = null, qrUrl = '', lanInfo = null;
const resumeParam = params.get('resume');
let resumeHandled = false;
if (resumeParam) resumeAsModal = false;
// network weather (predictive protection)
const sig = { rtts: [], risk: 0, quality: 'measuring', predicted: false, degradeStart: 0, eta: null };
let demoMenu = false;

// ---------------------------------------------------------------- event log
function addLog(msg, kind = 'info') {
  log.unshift({ t: Date.now(), msg, kind });
  log = log.slice(0, 120);
  store.set('log', log);
}
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3200);
}

// ---------------------------------------------------------------- document helpers
const docVal = (k) => doc[k]?.v;
const val = (k, s = S) => (s.drafts && k in s.drafts ? s.drafts[k].v : docVal(k));
const dk = (d, p) => `d:${d}:${p}`;
const wk = (d, w, p) => `w:${d}:${w}:${p}`;
const allKeys = (s = S) => new Set([...Object.keys(doc), ...Object.keys(s.drafts || {})]);
function setDraft(k, v) {
  if (k in S.drafts) S.drafts[k].v = v;
  else S.drafts[k] = { v, base: doc[k]?.ts ?? null };
  if (same(v, docVal(k)) && (doc[k] || v == null)) delete S.drafts[k];
}
function dashIds(s = S) {
  const out = [];
  for (const k of allKeys(s)) { const m = k.match(/^d:([^:]+):title$/); if (m && val(k, s) != null) out.push(m[1]); }
  return out.sort((a, b) => (doc[dk(a, 'title')] ? 0 : 1) - (doc[dk(b, 'title')] ? 0 : 1));
}
function widgetIds(d, s = S) {
  const out = [];
  const re = new RegExp(`^w:${d}:([^:]+):exists$`);
  for (const k of allKeys(s)) { const m = k.match(re); if (m && val(k, s)) out.push(m[1]); }
  return out;
}
const titleOf = (d, s = S) => val(dk(d, 'title'), s) || 'Untitled dashboard';
const wTitle = (d, w, s = S) => val(wk(d, w, 'title'), s) || 'Widget';
const draftCount = (d) => Object.keys(S.drafts).filter((k) => k.split(':')[1] === d).length;
function labelKey(k) {
  const p = k.split(':');
  if (p[0] === 'd') return `${titleOf(p[1])}: ${PROP[p[2]] || p[2]}`;
  if (p[0] === 'w') return `${wTitle(p[1], p[2])} (${titleOf(p[1])}): ${PROP[p[3]] || p[3]}`;
  return k;
}
function fmtVal(k, v) {
  if (v == null) return '(deleted)';
  if (k.endsWith(':exists')) return v ? 'added' : 'removed';
  if (k.endsWith(':publishedAt')) return new Date(v).toLocaleString();
  if (typeof v === 'string') return `“${v.length > 60 ? v.slice(0, 60) + '…' : v}”`;
  return String(v);
}

// ---------------------------------------------------------------- capture
let pushTimer;
function commit(fn, opts = {}) {
  fn(S);
  S.ts = Date.now();
  store.set('session', S);           // crash-safe: synchronous write on every change
  recordMoment(opts.label);
  sessionDirty = true;
  store.set('sessionDirty', true);
  clearTimeout(pushTimer);
  // adaptive sync: push almost immediately when the connection looks fragile
  pushTimer = setTimeout(pushSession, sig.quality === 'weak' ? 60 : 300);
  if (opts.render !== false) render();
}
function recordMoment(label) {
  const snap = JSON.parse(JSON.stringify(S));
  const last = timeline[timeline.length - 1];
  const lbl = label || diffLabel(last?.snap, snap);
  if (!lbl) return;
  if (!label && last && last.label === lbl && Date.now() - last.t < 4000) { last.snap = snap; last.t = Date.now(); }
  else timeline.push({ t: Date.now(), label: lbl, snap });
  if (timeline.length > 150) timeline = timeline.slice(-150);
  store.set('timeline', timeline);
}
function diffLabel(a, b) {
  if (!a) return 'Session started';
  if (a.route.dash !== b.route.dash) return b.route.dash ? `Opened “${titleOf(b.route.dash, b)}”` : 'Closed dashboard';
  if (a.route.stage !== b.route.stage) return `Moved to ${STAGES[b.route.stage].name}`;
  if (!same(a.drafts, b.drafts)) {
    const na = Object.keys(a.drafts).length, nb = Object.keys(b.drafts).length;
    if (!nb && na) return `Saved or cleared ${na} change(s)`;
    const k = Object.keys(b.drafts).find((x) => !same(a.drafts[x], b.drafts[x]));
    return k ? `Edited ${labelKey(k)}` : 'Reverted a change';
  }
  if (a.ui.selected !== b.ui.selected) return b.ui.selected && b.route.dash ? `Selected “${wTitle(b.route.dash, b.ui.selected, b)}”` : 'Cleared selection';
  if (!same(a.calc, b.calc)) return 'Updated scratch calculation';
  if (!same(a.publish, b.publish)) return 'Progressed publish flow';
  if (a.ui.zoom !== b.ui.zoom) return `Zoomed to ${Math.round(b.ui.zoom * 100)}%`;
  return null;
}
function restoreMoment(i) {
  const m = timeline[i];
  if (!m) return;
  previewIdx = null;
  tmOpen = false;
  const snap = JSON.parse(JSON.stringify(m.snap));
  commit((s) => { Object.assign(s, freshSession(), snap, { deviceId: DEV.id, deviceName: DEV.name }); }, { label: `Restored moment from ${clock24(m.t)}` });
  addLog(`Restored the moment from ${clock24(m.t)}: ${m.label}`, 'ok');
  toast(`Restored the moment from ${clock24(m.t)}`);
}

// ---------------------------------------------------------------- QR hand-off
let qrLib;
function loadQrLib() {
  if (window.QRCode) return Promise.resolve();
  return (qrLib ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js';
    s.onload = res;
    s.onerror = () => { qrLib = null; rej(new Error('QR library unavailable')); };
    document.head.appendChild(s);
  }));
}
async function openQr() {
  qrOpen = true; qrDataUrl = null;
  clearTimeout(pushTimer);
  await pushSession(); // make sure the server has this exact moment before the phone asks for it
  let origin = location.origin;
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) {
    try { lanInfo = lanInfo || (await api('/api/info')); if (lanInfo.lan?.[0]) origin = `${location.protocol}//${lanInfo.lan[0]}:${location.port || lanInfo.port}`; } catch { /* keep localhost */ }
  }
  const q = new URLSearchParams();
  if (WS !== 'demo') q.set('ws', WS);
  q.set('resume', DEV.id);
  qrUrl = `${origin}/?${q}`;
  render();
  try {
    await loadQrLib();
    const box = document.createElement('div');
    new window.QRCode(box, { text: qrUrl, width: 220, height: 220, correctLevel: window.QRCode.CorrectLevel.M });
    const c = box.querySelector('canvas');
    qrDataUrl = c ? c.toDataURL() : box.querySelector('img')?.src || 'none';
  } catch { qrDataUrl = 'none'; }
  addLog('Made a QR code to continue on another device', 'info');
  render();
}

// ---------------------------------------------------------------- network weather (predictive)
const avgRtt = () => { const r = sig.rtts.slice(-4); return r.length ? r.reduce((a, b) => a + b, 0) / r.length : 0; };
function slopeOf(arr) {
  const n = arr.length;
  if (n < 3) return 0;
  const mx = (n - 1) / 2, my = arr.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - mx) * (arr[i] - my); den += (i - mx) ** 2; }
  return num / den; // ms of added latency per probe (probes run every 2s)
}
let probing = false;
async function probe() {
  if (probing || !isOnline() || document.visibilityState === 'hidden') return;
  probing = true;
  let delay = 0;
  if (sig.degradeStart) {
    // Simulated degradation: stable for 2s, then latency ramps up, then the link drops at 16s.
    const el = Date.now() - sig.degradeStart;
    delay = el < 2000 ? 0 : Math.min(2200, ((el - 2000) / 12000) * 1800 + Math.random() * 120);
  }
  const t0 = performance.now();
  try { await fetch(`/api/ping?delay=${Math.round(delay)}&r=${Math.random()}`, { cache: 'no-store' }); sig.rtts.push(performance.now() - t0); }
  catch { sig.rtts.push(3000); }
  sig.rtts = sig.rtts.slice(-12);
  probing = false;
  assess();
  if (sig.degradeStart && Date.now() - sig.degradeStart > 16000) {
    sig.degradeStart = 0;
    addLog('Connection dropped (end of simulated degradation)', 'err');
    setSimOffline(true);
    return;
  }
  $('#header').innerHTML = renderHeader();
}
function assess() {
  const r = sig.rtts;
  if (r.length < 3) { sig.quality = 'measuring'; return; }
  const avg = avgRtt();
  const slope = slopeOf(r.slice(-6));
  const recent = r.slice(-4);
  const jitter = Math.sqrt(recent.reduce((a, b) => a + (b - avg) ** 2, 0) / recent.length);
  let risk = clamp(((avg - 120) / 1400) * 55, 0, 55) + clamp((slope / 150) * 35, 0, 35) + clamp((jitter / 400) * 10, 0, 10);
  const c = navigator.connection;
  if (c && /2g/.test(c.effectiveType || '')) risk += 25;
  sig.risk = Math.round(clamp(risk, 0, 100));
  sig.quality = sig.risk < 30 ? 'good' : sig.risk < 60 ? 'fair' : 'weak';
  if (sig.risk >= 50 && !sig.predicted) {
    sig.predicted = true;
    // ETA until latency crosses ~1.5s (effectively unusable), extrapolating the most recent trend.
    const recentSlope = slopeOf(r.slice(-3));
    const lastRtt = r[r.length - 1];
    sig.eta = recentSlope > 5 ? clamp(Math.round(((1500 - lastRtt) / recentSlope) * 2), 2, 60) : 15;
    protect(sig.eta);
  }
  if (sig.risk < 20) sig.predicted = false;
}
function protect(eta) {
  addLog(`Connection likely to drop in about ${eta}s. Sent the session, synced queued saves and refreshed the offline copy.`, 'warn');
  toast(`Your connection is getting worse, so your work has been secured early.`);
  clearTimeout(pushTimer);
  resync().catch(() => {});
}
async function pushSession() {
  if (!isOnline()) return;
  try {
    await api('/api/session', { session: S });
    sessionDirty = false;
    store.set('sessionDirty', false);
    markSync();
  } catch { /* retried on reconnect */ }
}
function markSync() { net.lastSync = Date.now(); store.set('lastSync', net.lastSync); }

// ---------------------------------------------------------------- network
const isOnline = () => navigator.onLine && !net.simOffline;
async function api(path, body) {
  if (!isOnline()) throw Object.assign(new Error('offline'), { offline: true });
  const q = `ws=${encodeURIComponent(WS)}&device=${encodeURIComponent(DEV.id)}&name=${encodeURIComponent(DEV.name)}`;
  const r = await fetch(`${path}?${q}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || r.status), { status: r.status, body: j });
  return j;
}
function connect() {
  if (net.es || !isOnline()) return;
  const es = new EventSource(`/api/events?ws=${encodeURIComponent(WS)}&device=${encodeURIComponent(DEV.id)}&name=${encodeURIComponent(DEV.name)}`);
  net.es = es;
  es.onopen = async () => {
    net.connected = true;
    addLog('Connected to sync server', 'ok');
    try { await resync(); } catch (e) { addLog('Resync failed: ' + e.message, 'err'); }
    render();
  };
  es.onmessage = (e) => { try { handle(JSON.parse(e.data)); } catch { /* ignore */ } };
  es.onerror = () => {
    if (net.connected) addLog('Lost the connection to the server. Working offline.', 'warn');
    net.connected = false;
    es.close();
    net.es = null;
    render();
    setTimeout(connect, 2500);
  };
}
function disconnect() {
  if (net.es) { net.es.close(); net.es = null; }
  net.connected = false;
}
function pendingKeys() { return new Set(outbox.map((o) => o.key)); }
function mergeFields(fields, authoritative) {
  const pend = pendingKeys();
  let changed = 0;
  for (const [k, e] of Object.entries(fields || {})) {
    observe(e.ts);
    const cur = doc[k];
    if (authoritative ? !(pend.has(k) && cur?.pending) : !cur || e.ts >= cur.ts) {
      if (!cur || cur.ts !== e.ts || cur.pending) changed++;
      doc[k] = e;
    }
  }
  store.set('doc', doc);
  return changed;
}
async function resync() {
  const st = await api('/api/state');
  mergeFields(st.fields, true);
  sessions = st.sessions || {};
  conflicts = st.conflicts || [];
  role = st.role;
  presence = st.presence || [];
  store.set('sessions', sessions); store.set('conflicts', conflicts); store.set('role', role);
  if (outbox.length) await flushOutbox();
  await pushSession();
  checkResume();
  if (resumeParam && !resumeHandled) {
    // Opened from a hand-off QR code: jump straight into that device's exact state.
    resumeHandled = true;
    const url = new URL(location.href);
    url.searchParams.delete('resume');
    window.history.replaceState(null, '', url);
    const s = sessions[resumeParam];
    if (s && resumeParam !== DEV.id) resumeFrom(s);
  }
  if (conflicts.length) showConflicts = true;
  markSync();
  booting = false;
}
let flushing = false;
async function flushOutbox() {
  if (flushing || !outbox.length || !isOnline()) return;
  flushing = true;
  const batch = outbox.slice();
  try {
    const res = await api('/api/ops', { ops: batch.map(({ prev, ...o }) => o), deviceName: DEV.name });
    outbox = outbox.slice(batch.length);
    store.set('outbox', outbox);
    mergeFields(res.fields, true);
    conflicts = res.allConflicts || conflicts;
    store.set('conflicts', conflicts);
    const real = batch.filter((o) => !o.resolves).length;
    if (real) addLog(`Synced ${real} change(s) to server`, 'ok');
    if (res.conflicts?.length) {
      addLog(`${res.conflicts.length} conflict(s): another device changed the same field`, 'warn');
      showConflicts = true;
    }
    markSync();
  } catch (e) {
    if (e.status === 403) {
      // Server refused: roll back the optimistic apply and give the user their work back as drafts.
      outbox = outbox.slice(batch.length);
      store.set('outbox', outbox);
      for (const op of batch.slice().reverse()) { if (op.prev) doc[op.key] = op.prev; else delete doc[op.key]; }
      store.set('doc', doc);
      commit((s) => { for (const op of batch) if (!op.resolves) s.drafts[op.key] = { v: op.v, base: op.base }; }, { render: false });
      role = e.body?.role || 'viewer';
      addLog('Save refused by the server: view-only access. Changes kept as unsaved.', 'err');
      toast('The server refused the save because you have view-only access. Your changes are kept as unsaved.');
    } else if (!e.offline) {
      addLog('Sync failed, will retry: ' + e.message, 'warn');
    }
  } finally {
    flushing = false;
    render();
  }
}

// ---------------------------------------------------------------- server push
function handle(msg) {
  switch (msg.type) {
    case 'fields': {
      const n = mergeFields(msg.fields, false);
      if (msg.from !== DEV.id && n) addLog(`${msg.devName} saved ${n} change(s)`, 'info');
      break;
    }
    case 'session':
      sessions[msg.session.deviceId] = msg.session;
      store.set('sessions', sessions);
      checkResume();
      break;
    case 'conflicts':
      if (msg.conflicts.length > conflicts.length) showConflicts = true;
      conflicts = msg.conflicts;
      store.set('conflicts', conflicts);
      break;
    case 'presence':
      presence = msg.presence;
      break;
    case 'role':
      role = msg.role;
      store.set('role', role);
      addLog(`${msg.by} changed access to ${role === 'editor' ? 'can edit' : 'view only'}`, 'warn');
      break;
    case 'handoff':
      if (msg.from === DEV.id && msg.to !== DEV.id) {
        handedOff = { name: msg.toName, t: Date.now() };
        addLog(`Your session was continued on ${msg.toName}`, 'info');
      }
      break;
    case 'reset':
      for (const k of Object.keys(localStorage)) if (k.startsWith(`ss.${WS}.`)) localStorage.removeItem(k);
      location.reload();
      return;
  }
  render();
}

// ---------------------------------------------------------------- resume / handoff
const meaningful = (s) => s && (s.route?.dash || Object.keys(s.drafts || {}).length);
function checkResume() {
  let best = null;
  for (const s of Object.values(sessions)) {
    if (s.deviceId === DEV.id || !meaningful(s)) continue;
    if (s.ts <= S.ts + 1500) continue;                       // we're already as fresh as they are
    if (dismissed[s.deviceId] && s.ts < dismissed[s.deviceId] + 30000) continue;
    if (!best || s.ts > best.ts) best = s;
  }
  resumeOffer = best;
}
function describe(s) {
  const items = [];
  const d = s.route?.dash;
  if (d) items.push({ k: 'Dashboard', v: titleOf(d, s) });
  if (d) items.push({ k: 'Step', v: `${s.route.stage + 1} of 4, ${STAGES[s.route.stage].name.toLowerCase()}` });
  const nd = Object.keys(s.drafts || {}).length;
  if (nd) items.push({ k: 'Unsaved changes', v: `${nd} change${nd > 1 ? 's' : ''} not saved yet` });
  if (d && s.ui?.selected && val(wk(d, s.ui.selected, 'exists'), s)) items.push({ k: 'Selected widget', v: wTitle(d, s.ui.selected, s) });
  const c = s.calc || {};
  if (c.base || c.tape?.length) items.push({ k: 'Rough working', v: c.base ? `Projecting ${money(projection(c))}${c.tape?.length ? `, ${c.tape.length} noted` : ''}` : `${c.tape.length} figure(s) noted` });
  const p = s.publish || {};
  const pdone = [p.validated?.ok, !!p.audience, !!p.note?.trim()].filter(Boolean).length;
  if (pdone) items.push({ k: 'Half-done task', v: `Publishing, ${pdone} of 3 steps done` });
  if (s.ui?.zoom && s.ui.zoom !== 1) items.push({ k: 'View', v: `Zoomed to ${Math.round(s.ui.zoom * 100)}%` });
  return items;
}
function resumeFrom(s) {
  const snap = JSON.parse(JSON.stringify(s));
  commit((me) => {
    Object.assign(me, freshSession(), snap, { deviceId: DEV.id, deviceName: DEV.name });
    delete me.receivedAt;
  }, { label: `Resumed from ${s.deviceName}` });
  addLog(`Reconstructed working state from ${s.deviceName} (${ago(s.ts)})`, 'ok');
  toast(`Carrying on from ${s.deviceName}`);
  api('/api/handoff', { from: s.deviceId, toName: DEV.name }).catch(() => {});
  resumeOffer = null;
  resumeAsModal = false;
  render();
}

// ---------------------------------------------------------------- actions
function saveDrafts() {
  const keys = Object.keys(S.drafts);
  if (!keys.length) return;
  if (role !== 'editor') {
    toast('You have view-only access, so this can\'t be saved yet. Your changes are kept.');
    addLog('Save blocked: view-only access', 'err');
    return;
  }
  const ops = keys.map((k) => ({ key: k, v: S.drafts[k].v, base: S.drafts[k].base, ts: tick(), dev: DEV.id, devName: DEV.name, prev: doc[k] || null }));
  for (const op of ops) doc[op.key] = { v: op.v, ts: op.ts, dev: op.dev, devName: op.devName, pending: true };
  outbox.push(...ops);
  store.set('outbox', outbox);
  store.set('doc', doc);
  commit((s) => { s.drafts = {}; });
  addLog(isOnline() ? `Saving ${ops.length} change(s)` : `Offline, so ${ops.length} change(s) will sync later`, isOnline() ? 'info' : 'warn');
  flushOutbox();
}
function resolveConflict(id, pick) {
  const c = conflicts.find((x) => x.id === id);
  if (!c) return;
  const chosen = pick === 'a' ? c.a : c.b;
  const op = { key: c.key, v: chosen.v, base: doc[c.key]?.ts ?? null, ts: tick(), dev: DEV.id, devName: DEV.name, resolves: id, prev: doc[c.key] || null };
  doc[c.key] = { v: op.v, ts: op.ts, dev: op.dev, devName: op.devName, pending: true };
  outbox.push(op);
  conflicts = conflicts.filter((x) => x.id !== id);
  store.set('outbox', outbox); store.set('doc', doc); store.set('conflicts', conflicts);
  addLog(`Kept ${fmtVal(c.key, chosen.v)} from ${chosen.devName}`, 'ok');
  if (!conflicts.length) showConflicts = false;
  flushOutbox();
  render();
}
function newDashboard() {
  const id = 'd' + uid();
  commit((s) => {
    setDraft(dk(id, 'title'), 'New dashboard');
    setDraft(dk(id, 'source'), '');
    setDraft(dk(id, 'range'), 'last-30');
    setDraft(dk(id, 'refresh'), 'daily');
    setDraft(dk(id, 'region'), 'all');
    setDraft(dk(id, 'status'), 'draft');
    setDraft(dk(id, 'version'), 0);
    s.route = { dash: id, stage: 0 };
    s.ui.selected = null;
  });
  addLog('Created a new dashboard (unsaved)', 'info');
}
function addWidget(type) {
  const d = S.route.dash;
  const id = type + uid().slice(0, 4);
  const taken = widgetIds(d).map((w) => +val(wk(d, w, 'y')) + +val(wk(d, w, 'h')));
  const y = clamp(taken.length ? Math.max(...taken) : 0, 0, ROWS - 3);
  const defaults = { kpi: [3, 3], bar: [5, 4], line: [5, 4], table: [4, 4] }[type];
  commit((s) => {
    const o = { exists: true, title: `New ${TYPES[type]}`, type, color: COLORS[widgetIds(d).length % COLORS.length], x: 0, y, w: defaults[0], h: defaults[1], metric: 'revenue', agg: 'sum', target: 0 };
    for (const [k, v] of Object.entries(o)) setDraft(wk(d, id, k), v);
    s.ui.selected = id;
    s.ui.inspectorTab = 'widget';
  });
}
function deleteWidget(w) {
  const d = S.route.dash;
  commit((s) => {
    setDraft(wk(d, w, 'exists'), null);
    if (s.ui.selected === w) s.ui.selected = null;
  });
}
function projection(c) {
  const b = parseFloat(c.base), g = parseFloat(c.growth), m = parseFloat(c.months);
  if (!isFinite(b)) return 0;
  return b * Math.pow(1 + (isFinite(g) ? g : 0) / 100, isFinite(m) ? m : 0);
}
function validateDash(d) {
  const issues = [];
  if (!val(dk(d, 'title'))?.trim()) issues.push('Dashboard needs a title');
  if (!val(dk(d, 'source'))) issues.push('No data source selected (step 1)');
  const ws = widgetIds(d);
  if (!ws.length) issues.push('Add at least one widget (step 2)');
  for (const w of ws) if (!val(wk(d, w, 'metric'))) issues.push(`“${wTitle(d, w)}” has no metric`);
  const kpiNoTarget = ws.filter((w) => val(wk(d, w, 'type')) === 'kpi' && !+val(wk(d, w, 'target')));
  return { ok: !issues.length, issues, warnings: kpiNoTarget.map((w) => `KPI “${wTitle(d, w)}” has no target (optional)`), at: Date.now() };
}
function publish() {
  const d = S.route.dash;
  if (role !== 'editor') { toast('You need edit access to publish.'); return; }
  commit((s) => {
    setDraft(dk(d, 'status'), 'published');
    setDraft(dk(d, 'version'), (+val(dk(d, 'version')) || 0) + 1);
    setDraft(dk(d, 'audience'), s.publish.audience);
    setDraft(dk(d, 'note'), s.publish.note);
    setDraft(dk(d, 'publishedAt'), Date.now());
    s.publish = { validated: null, audience: '', note: '' };
  }, { render: false });
  saveDrafts();
  addLog(`Published “${titleOf(d)}”`, 'ok');
  toast('Published');
}
async function setRole(r) {
  try { const res = await api('/api/role', { role: r }); role = res.role; store.set('role', role); addLog(`Access changed to ${role === 'editor' ? 'can edit' : 'view only'}`, 'warn'); }
  catch { toast('Changing permissions requires a connection.'); }
  render();
}
function setSimOffline(off) {
  net.simOffline = off;
  store.set('simOffline', off);
  Object.assign(sig, { rtts: [], risk: 0, quality: 'measuring', predicted: false, degradeStart: 0 });
  if (off) { disconnect(); addLog('Network switched off (simulated). Saves will wait on this device.', 'warn'); }
  else { addLog('Network switched back on. Reconnecting.', 'info'); connect(); }
  render();
}

// ---------------------------------------------------------------- charts
function series(seed, n = 8) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const out = [];
  for (let i = 0; i < n; i++) { h = (h * 1103515245 + 12345) >>> 0; out.push(25 + (h % 70)); }
  return out;
}
function widgetBody(d, w, type, color, metric) {
  const col = `var(--c-${color})`;
  const data = series(d + w + metric);
  const region = val(dk(d, 'region')) || 'all';
  if (type === 'kpi') {
    const total = data.reduce((a, b) => a + b, 0) * (metric === 'revenue' ? 240000 : metric === 'orders' ? 41 : 1.3);
    const target = +val(wk(d, w, 'target')) || 0;
    const shown = metric === 'revenue' ? money(total) : metric === 'churn' ? (data[0] / 20).toFixed(1) + '%' : num(total);
    const pct = target ? Math.round((total / target) * 100) : 0;
    return `<div class="kpi-v">${shown}</div><div class="kpi-d">Up ${(data[1] / 9).toFixed(1)}% on last period</div>
      ${target ? `<div class="kpi-bar"><span style="width:${Math.min(pct, 100)}%;background:${col}"></span></div><div class="kpi-t">${pct}% of the ${metric === 'revenue' ? money(target) : num(target)} target</div>` : ''}`;
  }
  if (type === 'bar') {
    const vals = data.slice(0, REGIONS.length);
    const max = Math.max(...vals);
    return `<div class="bars">${REGIONS.map(([id, l], i) => `<div class="bar ${region !== 'all' && region !== id ? 'dim' : ''}" title="${l}"><span style="height:${Math.round((vals[i] / max) * 100)}%;background:${col}"></span><em>${l}</em></div>`).join('')}</div>`;
  }
  if (type === 'line') {
    const pts = data.map((v, i) => `${(i / (data.length - 1)) * 100},${60 - v * 0.6}`).join(' ');
    return `<svg viewBox="0 0 100 60" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,60 ${pts} 100,60" fill="${col}" opacity=".1"/><polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg><div class="axis"><span>8 weeks ago</span><span>This week</span></div>`;
  }
  return `<table class="tbl">${CITIES.slice(0, 5).map((c, i) => `<tr><td>${c}</td><td>${metric === 'revenue' ? money(data[i] * 90000) : num(data[i] * 12)}</td></tr>`).join('')}</table>`;
}

// ---------------------------------------------------------------- render
function render() {
  const a = document.activeElement;
  const fid = a && a.id;
  let sel = null;
  try { sel = a && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null; } catch { sel = null; }

  // History preview: render the real UI from a past snapshot (read-only).
  const live = S;
  const previewing = previewIdx != null && timeline[previewIdx];
  if (previewing) S = timeline[previewIdx].snap;
  try {
    if (!previewing && S.route.dash && !dashIds().includes(S.route.dash)) S.route.dash = null;
    $('#header').innerHTML = renderHeader();
    $('#sidebar').innerHTML = renderSidebar();
    $('#main').innerHTML = renderMain();
    $('#inspector').innerHTML = renderInspector();
    renderDrawer();
    renderOverlay();
    restoreScroll();
  } finally {
    S = live;
  }
  document.body.classList.toggle('previewing', !!previewing);
  renderTimebar();

  if (fid) {
    const el = document.getElementById(fid);
    if (el && document.activeElement !== el) { el.focus({ preventScroll: true }); if (sel) try { el.setSelectionRange(...sel); } catch { /* n/a */ } }
  }
}
function restoreScroll() {
  const cw = $('.canvas-wrap');
  if (cw) { cw.scrollTop = S.ui.scroll.canvasTop || 0; cw.scrollLeft = S.ui.scroll.canvasLeft || 0; }
  $('#main').scrollTop = S.ui.scroll.mainTop || 0;
}

function renderTimebar() {
  const el = $('#timebar');
  el.hidden = !tmOpen;
  if (!tmOpen) return;
  const n = timeline.length;
  if (!n) {
    el.innerHTML = `<div class="tb-head"><b>History</b><span class="spacer"></span><button class="btn sm quiet" data-action="tm-close">Close</button></div><p class="muted">Nothing recorded yet. Every step you take from now on will appear here.</p>`;
    return;
  }
  // Keep the slider element stable so dragging it isn't interrupted by re-renders.
  if (!el.querySelector('#tm-range')) {
    el.innerHTML = `<div class="tb-head"><b>History</b><span class="tb-sub" id="tb-sub"></span><span class="spacer"></span><button class="btn sm quiet" data-action="tm-close">Back to now</button></div>
      <div class="tb-row"><button class="btn sm quiet" id="tm-prev" data-action="tm-step" data-d="-1" aria-label="Earlier">‹</button><input id="tm-range" type="range" min="0" data-tm aria-label="Move through recorded moments"><button class="btn sm quiet" id="tm-next" data-action="tm-step" data-d="1" aria-label="Later">›</button></div>
      <div class="tb-dyn"></div>`;
  }
  const i = previewIdx ?? n - 1;
  const m = timeline[i];
  const isLive = previewIdx == null;
  const r = $('#tm-range');
  r.max = n - 1;
  if (document.activeElement !== r) r.value = i;
  $('#tm-prev').disabled = i <= 0;
  $('#tm-next').disabled = isLive;
  $('#tb-sub').textContent = `${n} moments recorded on this device since ${clock24(timeline[0].t)}`;
  const from = clamp(i - 4, 0, Math.max(0, n - 9));
  const around = timeline.slice(from, from + 9).map((x, k) => ({ x, j: from + k }));
  el.querySelector('.tb-dyn').innerHTML = `
    <div><div class="tb-time">${isLive ? '<b>Now</b>, ' : ''}${clock24(m.t)} (${ago(m.t)})</div><div class="tb-label">${esc(m.label)}</div>
      <ul class="tb-facts">${describe(m.snap).slice(0, 4).map((f) => `<li>${esc(f.k)}: ${esc(f.v)}</li>`).join('')}</ul></div>
    <ol class="tb-events">${around.map(({ x, j }) => `<li class="${j === i ? 'cur' : ''}" data-action="tm-go" data-i="${j}"><span class="t">${clock24(x.t)}</span><span>${esc(x.label)}</span></li>`).join('')}</ol>
    <div class="tb-actions"><button class="btn primary" data-action="tm-restore" ${isLive ? 'disabled' : ''}>Restore this moment</button>
      <div class="muted">${isLive ? 'Drag the slider left to go back in time.' : 'You are looking at the past. Nothing changes until you restore.'}</div></div>`;
  el.querySelector('.tb-events .cur')?.scrollIntoView({ block: 'nearest' });
}

function renderHeader() {
  const online = isOnline();
  const netCls = !online ? 'bad' : net.connected ? 'good' : 'wait';
  const netTxt = !online ? (navigator.onLine ? 'Offline (simulated)' : 'Offline') : net.connected ? 'Online' : 'Connecting';
  const nd = Object.keys(S.drafts).length;
  const syncTxt = outbox.length ? `${outbox.length} waiting to sync` : nd ? `${nd} unsaved` : 'All saved';
  const syncCls = outbox.length ? 'wait' : nd ? 'draft' : '';
  const sigTxt = !online ? 'No connection' : sig.quality === 'measuring' ? 'Checking connection' : `Connection ${sig.quality}, ${Math.round(avgRtt())} ms${sig.risk >= 30 ? `, ${sig.risk}% risk` : ''}${sig.predicted ? ', work secured' : ''}`;
  const sigCls = !online || sig.quality === 'weak' ? 'bad' : sig.quality === 'fair' ? 'wait' : sig.quality === 'good' ? 'good' : '';
  return `
    <div class="brand"><svg class="mark" viewBox="0 0 13 20" aria-hidden="true"><path d="M0 0h13v20l-6.5-5L0 20z"/></svg>StateSync</div>
    <div class="status">
      <span class="hitem device" title="This device">${esc(DEV.name)}</span>
      <button class="hitem ${netCls}" data-action="toggle-net" title="Click to simulate losing or regaining the network"><i></i>${netTxt}</button>
      <span class="hitem ${syncCls}" title="Last synced ${ago(net.lastSync)}">${syncTxt}</span>
      <span class="hitem ${sigCls}" title="Forecast from the latency trend and jitter, measured every 2 seconds">${sigTxt}</span>
      ${conflicts.length ? `<button class="hitem alert" data-action="open-conflicts">${conflicts.length} conflict${conflicts.length > 1 ? 's' : ''} to resolve</button>` : ''}
      <button class="hitem" data-action="toggle-role" title="Permission level, checked by the server">${role === 'editor' ? 'Can edit' : 'View only'}</button>
    </div>
    <nav class="tools">
      <button class="tool ${tmOpen ? 'on' : ''}" data-action="tm-open">History</button>
      <button class="tool" data-action="qr">Open on phone</button>
      <button class="tool ${demoMenu ? 'on' : ''}" data-action="demo-menu" aria-expanded="${demoMenu}">Demo tools</button>
    </nav>
    ${demoMenu ? `<div class="menu" role="menu">
      <button data-action="crash">Crash this tab</button>
      <button data-action="degrade" ${!online || sig.degradeStart ? 'disabled' : ''}>Slowly degrade the network</button>
      <button data-action="toggle-net">${net.simOffline ? 'Go back online' : 'Go offline'}</button>
      <hr>
      <button data-action="toggle-drawer">${drawerOpen ? 'Hide' : 'Show'} the captured state</button>
      <button data-action="reset-demo">Reset demo data</button>
    </div>` : ''}`;
}

function renderSidebar() {
  const dashes = dashIds().map((id) => {
    const nd = draftCount(id);
    const isNew = !doc[dk(id, 'title')];
    const pub = val(dk(id, 'status')) === 'published';
    return `<button class="dash-link ${S.route.dash === id ? 'active' : ''}" data-action="open-dash" data-id="${id}">
      <span class="t">${esc(titleOf(id))}</span>
      <span class="meta">${isNew ? 'new' : pub ? `v${esc(val(dk(id, 'version')))}` : ''}</span>
      ${nd ? '<span class="dot" title="Unsaved changes"></span>' : ''}
    </button>`;
  }).join('');

  const live = new Set(presence.map((p) => p.device));
  const others = Object.values(sessions).filter((s) => s.deviceId !== DEV.id).sort((a, b) => b.ts - a.ts);
  const devs = others.map((s) => {
    const d = s.route?.dash;
    const nd = Object.keys(s.drafts || {}).length;
    const what = d ? `${titleOf(d, s)}, ${STAGES[s.route.stage].name.toLowerCase()}${nd ? `, ${nd} unsaved` : ''}` : 'Nothing open';
    return `<div class="dev">
      <div class="name"><i class="${live.has(s.deviceId) ? 'live' : ''}"></i>${esc(s.deviceName)}<small>${ago(s.ts)}</small></div>
      <p>${esc(what)}</p>
      ${meaningful(s) ? `<button class="go" data-action="resume-dev" data-id="${esc(s.deviceId)}">Continue here</button>` : ''}
    </div>`;
  }).join('');

  return `
    <div class="side-head"><span>Dashboards</span><button class="side-add" data-action="new-dash">New</button></div>
    ${dashes || '<p class="side-hint">No dashboards yet.</p>'}
    <div class="side-head"><span>Your devices</span></div>
    <div class="dev"><div class="name"><i class="${net.connected ? 'live' : ''}"></i>${esc(DEV.name)}<small>this one</small></div><p>Last captured ${ago(S.ts)}</p></div>
    ${devs || '<p class="side-hint">Open this page on your phone, or in another window with <code>?as=Tablet</code>, and it shows up here.</p>'}`;
}

function renderMain() {
  let notes = '';
  if (handedOff) {
    notes += `<div class="note"><div class="txt"><b>You carried on with this work on ${esc(handedOff.name)}</b><span>That happened ${ago(handedOff.t)}. Nothing is lost here; you can keep working on this device too.</span></div><button class="btn sm quiet" data-action="dismiss-handoff">OK</button></div>`;
  }
  if (resumeOffer && !resumeAsModal) {
    const s = resumeOffer;
    const d = s.route?.dash;
    const nd = Object.keys(s.drafts || {}).length;
    notes += `<div class="note"><div class="txt"><b>${esc(s.deviceName)} has more recent work</b><span>${d ? `${esc(titleOf(d, s))}, at ${STAGES[s.route.stage].name.toLowerCase()}` : ''}${nd ? `, with ${nd} unsaved change${nd > 1 ? 's' : ''}` : ''}. Captured ${ago(s.ts)}.</span></div>
      <button class="btn sm primary" data-action="resume-offer">Continue it here</button><button class="btn sm quiet" data-action="dismiss-offer">Not now</button></div>`;
  }
  if (!isOnline() && outbox.length) {
    notes += `<div class="note warn"><div class="txt"><b>You're offline</b><span>${outbox.length} saved change${outbox.length > 1 ? 's are' : ' is'} kept on this device and will sync on their own when the connection is back.</span></div></div>`;
  }
  if (role !== 'editor') {
    notes += `<div class="note err"><div class="txt"><b>You have view-only access</b><span>You can still look around and make drafts. The server will refuse saves and publishing until someone gives you edit access.</span></div></div>`;
  }

  const d = S.route.dash;
  if (!d) {
    return notes + `<div class="sheet" style="max-width:560px"><h3>Open a dashboard to begin</h3><p class="lede">Pick one from the list on the left, or start a new one. Whatever you do here, including edits you haven't saved, is kept safe and can be picked up on any of your devices.</p><button class="btn primary" data-action="new-dash">New dashboard</button></div>`;
  }
  const nd = Object.keys(S.drafts).length;
  const stage = S.route.stage;
  const pub = val(dk(d, 'status')) === 'published';
  const doneFlags = [!!val(dk(d, 'source')), widgetIds(d).length > 0, widgetIds(d).some((w) => +val(wk(d, w, 'target'))), pub];
  const regionName = (REGION_OPTS.find(([id]) => id === (val(dk(d, 'region')) || 'all')) || REGION_OPTS[0])[1];
  return `${notes}
    <div class="titlebar">
      <input id="f-title" class="title-input ${dk(d, 'title') in S.drafts ? 'drafted' : ''}" data-draft="${dk(d, 'title')}" value="${esc(val(dk(d, 'title')))}" aria-label="Dashboard name">
      <button class="btn quiet" data-action="discard" ${nd ? '' : 'disabled'}>Discard</button>
      <button class="btn primary" data-action="save" ${nd ? '' : 'disabled'}>${nd ? `Save ${nd} change${nd > 1 ? 's' : ''}` : 'Saved'}</button>
    </div>
    <p class="pubstate">${pub ? `<b>Published, version ${esc(val(dk(d, 'version')))}</b>, shared with ${esc(val(dk(d, 'audience')) || 'the team')}.` : 'Draft, not shared yet.'} Showing ${esc(regionName)}.</p>
    <ol class="steps">
      ${STAGES.map((s, i) => `<li><button class="step ${i === stage ? 'active' : ''} ${doneFlags[i] && i !== stage ? 'done' : ''}" data-action="stage" data-i="${i}" ${i === stage ? 'aria-current="step"' : ''}>
        <span class="n">${doneFlags[i] && i !== stage ? '✓' : i + 1}</span><span class="lbl">${s.name}</span><span class="sub">${doneFlags[i] && i !== stage ? 'done' : s.sub}</span></button></li>`).join('')}
    </ol>
    ${[renderSource, renderLayout, renderConfigure, renderPublish][stage](d)}`;
}

function renderSource(d) {
  const src = val(dk(d, 'source'));
  const srcDrafted = dk(d, 'source') in S.drafts;
  const region = val(dk(d, 'region')) || 'all';
  const regDrafted = dk(d, 'region') in S.drafts;
  const sel = (k, opts) => `<select id="f-${k}" class="input ${dk(d, k) in S.drafts ? 'drafted' : ''}" data-draft="${dk(d, k)}">${Object.entries(opts).map(([v, l]) => `<option value="${v}" ${val(dk(d, k)) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  return `<div class="sheet"><h3>Where should the numbers come from?</h3><p class="lede">Choices here stay highlighted as unsaved until you press Save. They are kept safe either way.</p>
    <div class="sources">${SOURCES.map((s) => `<button class="source ${src === s.id ? 'sel' : ''} ${src === s.id && srcDrafted ? 'drafted' : ''}" data-action="set" data-key="${dk(d, 'source')}" data-value="${s.id}"><b>${s.name}</b><span>${s.desc}</span></button>`).join('')}</div>
    <div class="field"><label>Region</label>
      <div class="chips">${REGION_OPTS.map(([id, l]) => `<button class="chip ${region === id ? 'sel' : ''} ${region === id && regDrafted ? 'drafted' : ''}" data-action="set" data-key="${dk(d, 'region')}" data-value="${id}">${l}</button>`).join('')}</div>
    </div>
    <div class="row2">
      <div class="field"><label for="f-range">Period</label>${sel('range', { 'last-7': 'Last 7 days', 'last-30': 'Last 30 days', 'last-90': 'Last 90 days', fy: 'This financial year (from 1 April)' })}</div>
      <div class="field"><label for="f-refresh">Refresh</label>${sel('refresh', { realtime: 'Live', hourly: 'Every hour', daily: 'Once a day' })}</div>
    </div>
    <div class="foot"><button class="btn primary" data-action="stage" data-i="1">Next: layout</button></div></div>`;
}

function renderLayout(d) {
  const z = S.ui.zoom;
  const main = $('#main');
  if (main && main.clientWidth) {
    const pad = parseFloat(getComputedStyle(main).paddingLeft) * 2;
    CW = Math.max(52, Math.min(104, Math.floor((main.clientWidth - pad - 70) / COLS)));
  }
  const ws = widgetIds(d).map((w) => {
    const g = (p) => val(wk(d, w, p));
    const x = +g('x'), y = +g('y'), ww = +g('w'), hh = +g('h');
    const edited = Object.keys(S.drafts).some((k) => k.startsWith(`w:${d}:${w}:`));
    const isNew = !doc[wk(d, w, 'exists')];
    return `<div class="widget ${S.ui.selected === w ? 'sel' : ''} ${isNew ? 'fresh' : ''}" data-wid="${w}" style="--wc:var(--c-${g('color')});left:${x * CW + 4}px;top:${y * CH + 4}px;width:${ww * CW - 8}px;height:${hh * CH - 8}px">
      <div class="wh"><span class="t ${edited ? 'drafted' : ''}">${esc(g('title'))}</span>${edited ? '<span class="flag">unsaved</span>' : ''}</div>
      <div class="wb">${widgetBody(d, w, g('type'), g('color'), g('metric'))}</div></div>`;
  }).join('');
  return `<div class="sheet">
    <div class="toolbar">
      <span class="lbl">Add</span>
      ${Object.entries(TYPES).map(([t, l]) => `<button class="btn sm quiet" data-action="add-widget" data-type="${t}">${l}</button>`).join('')}
      <span class="spacer"></span>
      <button class="btn sm quiet" data-action="zoom" data-d="-0.1" aria-label="Zoom out">−</button><span class="zoom">${Math.round(z * 100)}%</span><button class="btn sm quiet" data-action="zoom" data-d="0.1" aria-label="Zoom in">+</button>
    </div>
    <div class="canvas-wrap">
      <div style="width:${COLS * CW * z + 14}px;height:${ROWS * CH * z}px">
        <div class="canvas" style="width:${COLS * CW}px;height:${ROWS * CH}px;transform:scale(${z})">${ws}</div>
      </div>
    </div>
    <p class="muted" style="margin:10px 0 0">Drag a widget to move it, click to select it. Where you've scrolled and zoomed is remembered too.</p></div>`;
}

function renderConfigure(d) {
  const w = S.ui.selected && widgetIds(d).includes(S.ui.selected) ? S.ui.selected : null;
  const c = S.calc;
  const result = projection(c);
  const picker = (cur) => `<div class="wpick">${widgetIds(d).map((id) => `<button class="btn sm ${id === cur ? 'primary' : 'quiet'}" data-action="select" data-wid="${id}">${esc(wTitle(d, id))}</button>`).join('')}</div>`;
  let left;
  if (!w) {
    left = `<div class="sheet"><h3>Choose a widget</h3><p class="lede">Pick the widget whose metric and target you want to set.</p>${picker(null)}</div>`;
  } else {
    const f = (p) => wk(d, w, p);
    const sel = (p, opts) => `<select id="f-${p}" class="input ${f(p) in S.drafts ? 'drafted' : ''}" data-draft="${f(p)}">${Object.entries(opts).map(([v, l]) => `<option value="${v}" ${val(f(p)) === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    left = `<div class="sheet"><h3>${esc(wTitle(d, w))}</h3><p class="lede">${TYPES[val(f('type'))]}. Choose what it measures and the number you're aiming for.</p>
      <div class="row2"><div class="field"><label for="f-metric">Metric</label>${sel('metric', METRICS)}</div><div class="field"><label for="f-agg">Combine by</label>${sel('agg', { sum: 'Total', avg: 'Average', max: 'Highest' })}</div></div>
      <div class="field"><label for="f-target">Target${val(f('metric')) === 'revenue' ? ' in ₹' : ''}</label><input id="f-target" type="number" class="input ${f('target') in S.drafts ? 'drafted' : ''}" data-draft="${f('target')}" data-num value="${esc(val(f('target')))}"></div>
      ${+val(f('target')) && val(f('metric')) === 'revenue' ? `<p class="muted" style="margin:-8px 0 14px">That's ${money(val(f('target')))}.</p>` : ''}
      ${picker(w)}</div>`;
  }
  return `<div class="pair">${left}
    <div class="sheet"><h3>Rough working</h3>
      <p class="scratch-note">Scratch maths for picking a target. It isn't saved to the dashboard, but it survives crashes, reloads and switching devices.</p>
      <div class="field"><label for="c-base">Starting figure (₹)</label><input id="c-base" type="number" class="input" data-sess="calc.base" value="${esc(c.base)}" placeholder="e.g. 8500000"></div>
      <div class="row2"><div class="field"><label for="c-growth">Growth per month (%)</label><input id="c-growth" type="number" class="input" data-sess="calc.growth" value="${esc(c.growth)}" placeholder="4.5"></div>
      <div class="field"><label for="c-months">Months</label><input id="c-months" type="number" class="input" data-sess="calc.months" value="${esc(c.months)}" placeholder="6"></div></div>
      <div class="muted">Projected</div><div class="calc-out">${money(result)}</div>
      <div class="wpick"><button class="btn sm quiet" data-action="calc-tape" ${c.base ? '' : 'disabled'}>Note it down</button>
      <button class="btn sm primary" data-action="calc-apply" ${w && c.base ? '' : 'disabled'}>Use as target${w ? ` for ${esc(wTitle(d, w))}` : ''}</button>
      <button class="btn sm quiet" data-action="calc-clear">Clear</button></div>
      ${c.tape.length ? `<ul class="tape">${c.tape.map((t) => `<li><span>${esc(t.label)}</span><b>${money(t.value)}</b></li>`).join('')}</ul>` : ''}
    </div></div>`;
}

function renderPublish(d) {
  const p = S.publish;
  const vr = p.validated;
  const steps = [!!vr?.ok, !!p.audience, !!p.note.trim()];
  const done = steps.filter(Boolean).length;
  const nd = draftCount(d);
  return `<div class="sheet" style="max-width:760px"><h3>Publish ${esc(titleOf(d))}</h3>
    <p class="lede">Three short steps. If you leave halfway, by closing the tab or switching devices, you come back to the same step.</p>
    <div class="progress"><div style="width:${(done / 3) * 100}%"></div></div><div class="muted">${done} of 3 done</div>
    <ol class="checklist">
      <li><span class="check ${steps[0] ? 'done' : ''}">${steps[0] ? '✓' : '1'}</span><div><h4>Check the dashboard</h4>
        <button class="btn sm quiet" data-action="validate">${vr ? 'Check again' : 'Run the check'}</button>
        ${vr ? `<span class="muted" style="margin-left:8px">last run ${ago(vr.at)}</span>${vr.issues.length ? `<ul class="issues">${vr.issues.map((i) => `<li class="bad">${esc(i)}</li>`).join('')}</ul>` : '<div class="ok-line">Everything needed is in place.</div>'}${vr.warnings.length ? `<ul class="issues">${vr.warnings.map((i) => `<li class="soft">${esc(i)}</li>`).join('')}</ul>` : ''}` : ''}
      </div></li>
      <li><span class="check ${steps[1] ? 'done' : ''}">${steps[1] ? '✓' : '2'}</span><div><h4>Who should see it?</h4>
        <select id="p-aud" class="input" data-sess="publish.audience" style="max-width:300px">${['', 'Just me', 'Zonal sales managers', 'Leadership team', 'Everyone in the company'].map((x) => `<option value="${x}" ${p.audience === x ? 'selected' : ''}>${x || 'Choose…'}</option>`).join('')}</select>
      </div></li>
      <li><span class="check ${steps[2] ? 'done' : ''}">${steps[2] ? '✓' : '3'}</span><div><h4>What changed?</h4>
        <textarea id="p-note" class="input" data-sess="publish.note" placeholder="For example: added the North-East zone and set the Diwali target">${esc(p.note)}</textarea>
      </div></li>
    </ol>
    <div class="foot">
      ${nd ? `<span class="muted">${nd} unsaved change${nd > 1 ? 's' : ''} will be saved when you publish.</span>` : ''}
      <button class="btn primary" data-action="publish" ${done === 3 && role === 'editor' ? '' : 'disabled'}>Publish</button>
    </div></div>`;
}

function renderInspector() {
  const d = S.route.dash;
  const nd = Object.keys(S.drafts).length;
  const tab = S.ui.inspectorTab;
  let body = '';
  if (tab === 'widget') {
    const w = d && S.ui.selected && widgetIds(d).includes(S.ui.selected) ? S.ui.selected : null;
    if (!w) body = `<div class="empty"><b>No widget selected</b>Click a widget on the layout to change it here.</div>`;
    else {
      const f = (p) => wk(d, w, p);
      const cls = (p) => (f(p) in S.drafts ? 'drafted' : '');
      body = `<div class="ipad">
        <div class="field"><label for="i-title">Name</label><input id="i-title" class="input ${cls('title')}" data-draft="${f('title')}" value="${esc(val(f('title')))}"></div>
        <div class="field"><label for="i-type">Shown as</label><select id="i-type" class="input ${cls('type')}" data-draft="${f('type')}">${Object.entries(TYPES).map(([v, l]) => `<option value="${v}" ${val(f('type')) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="field"><label>Colour</label><div class="swatches">${COLORS.map((c) => `<button class="${val(f('color')) === c ? 'sel' : ''}" style="background:var(--c-${c})" data-action="set" data-key="${f('color')}" data-value="${c}" aria-label="${c}"></button>`).join('')}</div></div>
        <div class="row2"><div class="field"><label for="i-w">Width</label><input id="i-w" type="number" min="2" max="12" class="input ${cls('w')}" data-draft="${f('w')}" data-num value="${esc(val(f('w')))}"></div>
        <div class="field"><label for="i-h">Height</label><input id="i-h" type="number" min="2" max="10" class="input ${cls('h')}" data-draft="${f('h')}" data-num value="${esc(val(f('h')))}"></div></div>
        <p class="pos">Sits at column ${val(f('x'))}, row ${val(f('y'))}.</p>
        <button class="btn sm danger" data-action="delete-widget" data-wid="${w}">Remove widget</button></div>`;
    }
  } else {
    body = nd ? `<div class="ipad">${Object.entries(S.drafts).map(([k, dr]) => {
      const stale = doc[k] && dr.base !== doc[k].ts && doc[k].dev !== DEV.id;
      return `<div class="draft-item"><div><div class="k">${esc(labelKey(k))}</div>
        <div class="chg">${doc[k] ? `<s>${esc(fmtVal(k, docVal(k)))}</s> to ` : ''}<mark>${esc(fmtVal(k, dr.v))}</mark></div>
        ${stale ? `<div class="stale">${esc(doc[k].devName)} changed this after you started. Saving will ask you which version to keep.</div>` : ''}</div>
        <button class="revert" data-action="revert" data-key="${esc(k)}">Undo</button></div>`;
    }).join('')}<button class="btn primary" style="width:100%;justify-content:center;margin-top:14px" data-action="save">Save all ${nd}</button></div>`
      : `<div class="empty"><b>Nothing unsaved</b>Changes you make show up here, highlighted, until you save them.</div>`;
  }
  return `<div class="tabs"><button class="${tab === 'widget' ? 'active' : ''}" data-action="itab" data-tab="widget">Selected widget</button>
    <button class="${tab === 'drafts' ? 'active' : ''}" data-action="itab" data-tab="drafts">Unsaved${nd ? `<span class="count">${nd}</span>` : ''}</button></div>${body}`;
}

function renderDrawer() {
  const el = $('#drawer');
  el.hidden = !drawerOpen;
  if (!drawerOpen) return;
  const snap = JSON.stringify({ ...S, drafts: Object.fromEntries(Object.entries(S.drafts).map(([k, v]) => [k, v.v])) }, null, 2);
  el.innerHTML = `<div class="dcol"><h4>What this device has captured <span>${new Blob([JSON.stringify(S)]).size} bytes, ${ago(S.ts)}</span></h4><pre>${esc(snap)}</pre></div>
    <div class="dcol"><h4>What happened <button class="btn sm" data-action="reset-demo">Reset demo data</button></h4>
    <ul class="log">${log.slice(0, 80).map((l) => `<li><span class="t">${clock24(l.t)}</span><span class="${l.kind}">${esc(l.msg)}</span></li>`).join('')}</ul></div>`;
}

function renderOverlay() {
  const el = $('#overlay');
  let html = '';
  if (qrOpen) {
    const local = /\/\/(localhost|127\.0\.0\.1)/.test(qrUrl);
    html = `<div class="modal" role="dialog" aria-labelledby="m-h"><div class="mh"><h2 id="m-h">Open this on your phone</h2><p>Scan the code with your phone's camera. It opens on this exact screen, with the same step, the same selection and your unsaved changes.</p></div>
      <div class="mb">
        ${!qrDataUrl ? '<p class="muted" style="text-align:center">Making the code…</p>' : qrDataUrl === 'none' ? '<p class="muted" style="text-align:center">The QR code needs an internet connection to draw. You can still copy the link below.</p>' : `<img class="qr" src="${qrDataUrl}" width="220" height="220" alt="QR code for the link below">`}
        <div class="qr-url"><code>${esc(qrUrl)}</code></div>
        ${local ? `<div class="note warn" style="margin:12px 0 0"><div class="txt"><span>This link points at localhost, which your phone can't reach. Connect this computer to Wi-Fi, or deploy the app, and try again.</span></div></div>` : ''}
      </div>
      <div class="mf"><button class="btn quiet" data-action="qr-copy">Copy link</button><button class="btn primary" data-action="qr-close">Done</button></div></div>`;
  } else if (resumeOffer && resumeAsModal) {
    const s = resumeOffer;
    html = `<div class="modal" role="dialog" aria-labelledby="m-h"><div class="mh"><h2 id="m-h">Pick up where you left off?</h2><p>This is where you were on ${esc(s.deviceName)}, ${ago(s.ts)}.</p></div>
      <div class="mb"><ul class="recon">${describe(s).map((r) => `<li><span class="rk">${esc(r.k)}</span><span class="rv">${esc(r.v)}</span></li>`).join('')}</ul></div>
      <div class="mf"><button class="btn quiet" data-action="dismiss-offer">Start fresh</button><button class="btn primary" data-action="resume-offer">Carry on here</button></div></div>`;
  } else if (showConflicts && conflicts.length) {
    html = `<div class="modal" role="dialog" aria-labelledby="m-h"><div class="mh"><h2 id="m-h">${conflicts.length === 1 ? 'One change needs your decision' : `${conflicts.length} changes need your decision`}</h2><p>Two devices changed the same thing while they were out of touch. Everything else was combined automatically.</p></div>
      <div class="mb">${conflicts.map((c) => `<div class="conflict"><div class="ck">${esc(labelKey(c.key))}</div><div class="choices">
        ${['a', 'b'].map((p) => `<button class="choice" data-action="resolve" data-id="${c.id}" data-pick="${p}"><div class="cw ${p === 'b' ? 'lost' : ''}">${p === 'a' ? 'Showing now' : 'Was replaced'}</div><div class="cv">${esc(fmtVal(c.key, c[p].v))}</div><div class="cm">${esc(c[p].devName)} at ${clock24(+c[p].ts.split(':')[0])}</div></button>`).join('')}
      </div></div>`).join('')}</div>
      <div class="mf"><button class="btn quiet" data-action="close-conflicts">Decide later</button></div></div>`;
  }
  el.hidden = !html;
  el.innerHTML = html;
}

// ---------------------------------------------------------------- input events
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-action]');
  if (!t) { if (demoMenu && !e.target.closest('.menu')) { demoMenu = false; render(); } return; }
  const a = t.dataset.action;
  if (a !== 'demo-menu') demoMenu = false;
  if (previewIdx != null && !a.startsWith('tm-')) { toast('You\'re looking at the past. Restore this moment or go back to now first.'); return render(); }
  switch (a) {
    case 'demo-menu': demoMenu = !demoMenu; return render();
    case 'degrade':
      sig.degradeStart = Date.now();
      sig.predicted = false;
      addLog('Started slowly degrading the network (simulated). It drops in about 16s.', 'warn');
      toast('The network will get slower for about 15 seconds, then drop. Watch the connection status.');
      return render();
    case 'qr': return openQr();
    case 'qr-close': qrOpen = false; return render();
    case 'qr-copy': navigator.clipboard?.writeText(qrUrl).then(() => toast('Link copied'), () => toast(qrUrl)); return;
    case 'tm-open': tmOpen = !tmOpen; previewIdx = null; return render();
    case 'tm-close': tmOpen = false; previewIdx = null; return render();
    case 'tm-go': previewIdx = +t.dataset.i >= timeline.length - 1 ? null : +t.dataset.i; return render();
    case 'tm-step': {
      const next = clamp((previewIdx ?? timeline.length - 1) + +t.dataset.d, 0, timeline.length - 1);
      previewIdx = next >= timeline.length - 1 ? null : next;
      return render();
    }
    case 'tm-restore': return restoreMoment(previewIdx);
    case 'toggle-net': return setSimOffline(!net.simOffline);
    case 'toggle-role': return setRole(role === 'editor' ? 'viewer' : 'editor');
    case 'toggle-drawer': drawerOpen = !drawerOpen; store.set('drawer', drawerOpen); return render();
    case 'crash':
      addLog('Tab crashed (simulated), with no warning and no save', 'err');
      document.body.innerHTML = '<div style="display:grid;place-items:center;height:100vh;font:600 22px system-ui;color:#b3263e;background:#f2f4f3">This tab has crashed</div>';
      return setTimeout(() => location.reload(), 900);
    case 'open-dash': return commit((s) => { if (s.route.dash) s.stageByDash[s.route.dash] = s.route.stage; s.route = { dash: t.dataset.id, stage: s.stageByDash[t.dataset.id] || 0 }; s.ui.selected = null; s.ui.scroll = { canvasTop: 0, canvasLeft: 0, mainTop: 0 }; s.publish = { validated: null, audience: '', note: '' }; });
    case 'new-dash': return newDashboard();
    case 'stage': return commit((s) => { s.route.stage = +t.dataset.i; s.ui.scroll.mainTop = 0; });
    case 'set': return commit(() => setDraft(t.dataset.key, t.dataset.value));
    case 'save': return saveDrafts();
    case 'discard': addLog(`Discarded ${Object.keys(S.drafts).length} unsaved change(s)`, 'warn'); return commit((s) => { s.drafts = {}; });
    case 'revert': return commit((s) => { delete s.drafts[t.dataset.key]; });
    case 'add-widget': return addWidget(t.dataset.type);
    case 'delete-widget': return deleteWidget(t.dataset.wid);
    case 'select': return commit((s) => { s.ui.selected = t.dataset.wid; });
    case 'zoom': return commit((s) => { s.ui.zoom = Math.round(clamp(s.ui.zoom + +t.dataset.d, 0.5, 1.5) * 10) / 10; });
    case 'itab': return commit((s) => { s.ui.inspectorTab = t.dataset.tab; });
    case 'calc-tape': return commit((s) => { const c = s.calc; s.calc.tape.unshift({ label: `${money(+c.base)} growing ${c.growth || 0}% a month for ${c.months || 0} months`, value: projection(c) }); s.calc.tape = s.calc.tape.slice(0, 20); });
    case 'calc-apply': return commit((s) => { setDraft(wk(s.route.dash, s.ui.selected, 'target'), Math.round(projection(s.calc))); });
    case 'calc-clear': return commit((s) => { s.calc = { base: '', growth: '', months: '', tape: [] }; });
    case 'validate': return commit((s) => { s.publish.validated = validateDash(s.route.dash); });
    case 'publish': return publish();
    case 'resume-offer': return resumeOffer && resumeFrom(resumeOffer);
    case 'resume-dev': { const s = sessions[t.dataset.id]; return s && resumeFrom(s); }
    case 'dismiss-offer': if (resumeOffer) { dismissed[resumeOffer.deviceId] = resumeOffer.ts; store.set('dismissed', dismissed); } resumeOffer = null; resumeAsModal = false; return render();
    case 'dismiss-handoff': handedOff = null; return render();
    case 'open-conflicts': showConflicts = true; return render();
    case 'close-conflicts': showConflicts = false; return render();
    case 'resolve': return resolveConflict(t.dataset.id, t.dataset.pick);
    case 'reset-demo':
      if (!confirm('Reset all demo data for every device in this workspace?')) return;
      return api('/api/reset', {}).catch(() => toast('Reset needs a connection.'));
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if ('tm' in t.dataset) {
    const v = +t.value;
    previewIdx = v >= timeline.length - 1 ? null : v;
    return render();
  }
  if (previewIdx != null) return;
  if (t.dataset.draft) {
    let v = t.value;
    if ('num' in t.dataset) v = v === '' ? 0 : +v;
    if (t.dataset.draft.endsWith(':w')) v = clamp(v, 2, 12);
    if (t.dataset.draft.endsWith(':h')) v = clamp(v, 2, 10);
    return commit(() => setDraft(t.dataset.draft, v));
  }
  if (t.dataset.sess) {
    const [a, b] = t.dataset.sess.split('.');
    return commit((s) => { s[a][b] = t.value; });
  }
});

// scroll capture (throttled, no re-render)
let scrollT;
document.addEventListener('scroll', (e) => {
  const t = e.target;
  const isCanvas = t.classList && t.classList.contains('canvas-wrap');
  const isMain = t.id === 'main';
  if (!isCanvas && !isMain) return;
  clearTimeout(scrollT);
  scrollT = setTimeout(() => commit((s) => {
    if (isCanvas) { s.ui.scroll.canvasTop = t.scrollTop; s.ui.scroll.canvasLeft = t.scrollLeft; }
    else s.ui.scroll.mainTop = t.scrollTop;
  }, { render: false }), 120);
}, true);

// drag widgets on the canvas
document.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.widget[data-wid]');
  if (!el || e.button !== 0 || previewIdx != null) return;
  const d = S.route.dash, w = el.dataset.wid;
  const x0 = +val(wk(d, w, 'x')), y0 = +val(wk(d, w, 'y')), ww = +val(wk(d, w, 'w')), hh = +val(wk(d, w, 'h'));
  const sx = e.clientX, sy = e.clientY, z = S.ui.zoom;
  let nx = x0, ny = y0, moved = false;
  el.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z;
    if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
    if (!moved) return;
    el.classList.add('dragging');
    nx = clamp(Math.round(x0 + dx / CW), 0, COLS - ww);
    ny = clamp(Math.round(y0 + dy / CH), 0, ROWS - hh);
    el.style.left = `${nx * CW + 4}px`;
    el.style.top = `${ny * CH + 4}px`;
  };
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    commit((s) => {
      s.ui.selected = w;
      s.ui.inspectorTab = 'widget';
      if (moved && (nx !== x0 || ny !== y0)) { setDraft(wk(d, w, 'x'), nx); setDraft(wk(d, w, 'y'), ny); }
    });
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
});

// ---------------------------------------------------------------- lifecycle
window.addEventListener('online', () => { addLog('Device is back online', 'ok'); connect(); render(); });
window.addEventListener('offline', () => { addLog('This device went offline. Saves will wait here.', 'warn'); disconnect(); render(); });
// Last-chance push when the tab is hidden or closed (sendBeacon survives page unload).
function beaconSession() {
  if (!isOnline() || !sessionDirty) return;
  const q = `ws=${encodeURIComponent(WS)}&device=${encodeURIComponent(DEV.id)}&name=${encodeURIComponent(DEV.name)}`;
  navigator.sendBeacon(`/api/session?${q}`, new Blob([JSON.stringify({ session: S })], { type: 'application/json' }));
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') beaconSession(); else render(); });
window.addEventListener('pagehide', beaconSession);
let resizeT; window.addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => { if (S.route.dash && S.route.stage === 1) render(); }, 150); });
setInterval(() => { if (!document.querySelector(':focus')) render(); }, 15000); // refresh "x min ago" labels

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------------------------------------------------------------- boot
if (bootRestoredLocal) {
  const nd = Object.keys(S.drafts).length;
  addLog(`Restored local state from ${ago(S.ts)}${nd ? ` incl. ${nd} unsaved change(s)` : ''} (crash/close recovery)`, 'ok');
  setTimeout(() => toast(`Back where you were${nd ? `, with ${nd} unsaved change${nd > 1 ? 's' : ''} intact` : ''}`), 300);
} else {
  addLog(`First visit from ${DEV.name}. Looking for work on your other devices.`, 'info');
}
if (outbox.length) addLog(`${outbox.length} queued change(s) waiting to sync`, 'warn');
recordMoment(bootRestoredLocal ? 'Reopened after a reload or crash' : timeline.length ? null : 'Session started');
checkResume();
render();
connect();
setInterval(probe, 2000);
probe();
