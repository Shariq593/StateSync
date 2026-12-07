// StateSync sync server — zero dependencies (Node 18+).
// Responsibilities:
//   * Shared document: field-level LWW registers ordered by hybrid logical clocks (HLC)
//   * Concurrent-edit detection -> conflicts that a human resolves (persisted, survive restarts)
//   * Per-device working-state snapshots ("sessions") for cross-device resume
//   * Permission enforcement (viewer role cannot write)
//   * Server-Sent Events push to every connected device
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const PUB = path.join(__dirname, 'public');
const DATA = path.join(__dirname, 'data', 'db.json');

// ---------- persistence ----------
let db = { workspaces: {} };
try { db = JSON.parse(fs.readFileSync(DATA, 'utf8')); } catch { /* first run */ }
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(DATA), { recursive: true });
    fs.writeFile(DATA, JSON.stringify(db), () => {});
  }, 150);
}

const SEED_TS = '000000000000000:00000:seed';
function seed() {
  const f = {};
  const set = (k, v) => (f[k] = { v, ts: SEED_TS, dev: 'seed', devName: 'Seed data' });
  const dash = (id, o) => { for (const [k, v] of Object.entries(o)) set(`d:${id}:${k}`, v); };
  const wid = (d, id, o) => { set(`w:${d}:${id}:exists`, true); for (const [k, v] of Object.entries(o)) set(`w:${d}:${id}:${k}`, v); };

  dash('festive', { title: 'Festive season sales', source: 'sales', region: 'all', range: 'last-90', refresh: 'hourly', status: 'draft', version: 0 });
  wid('festive', 'kpi1', { title: 'Total revenue', type: 'kpi', color: 'indigo', x: 0, y: 0, w: 3, h: 3, metric: 'revenue', agg: 'sum', target: 120000000 });
  wid('festive', 'bar1', { title: 'Revenue by zone', type: 'bar', color: 'peacock', x: 3, y: 0, w: 6, h: 5, metric: 'revenue', agg: 'sum', target: 0 });
  wid('festive', 'kpi2', { title: 'Orders', type: 'kpi', color: 'haldi', x: 9, y: 0, w: 3, h: 3, metric: 'orders', agg: 'sum', target: 0 });
  wid('festive', 'line1', { title: 'Weekly orders', type: 'line', color: 'sindoor', x: 0, y: 3, w: 3, h: 5, metric: 'orders', agg: 'sum', target: 0 });
  wid('festive', 'tbl1', { title: 'Top cities', type: 'table', color: 'slate', x: 9, y: 3, w: 3, h: 5, metric: 'revenue', agg: 'max', target: 0 });

  dash('support', { title: 'Support desk, South zone', source: 'support', region: 'south', range: 'last-30', refresh: 'realtime', status: 'draft', version: 0 });
  wid('support', 'kpi1', { title: 'Open tickets', type: 'kpi', color: 'sindoor', x: 0, y: 0, w: 4, h: 3, metric: 'tickets', agg: 'sum', target: 150 });
  wid('support', 'bar1', { title: 'Tickets by zone', type: 'bar', color: 'peacock', x: 4, y: 0, w: 8, h: 4, metric: 'tickets', agg: 'sum', target: 0 });
  wid('support', 'tbl1', { title: 'Busiest cities', type: 'table', color: 'leaf', x: 0, y: 3, w: 4, h: 4, metric: 'tickets', agg: 'sum', target: 0 });

  return { fields: f, sessions: {}, conflicts: [], role: 'editor' };
}

function getWs(id) {
  if (!db.workspaces[id]) { db.workspaces[id] = seed(); persist(); }
  return db.workspaces[id];
}

// ---------- realtime (SSE) ----------
const clients = new Map(); // wsId -> Set<{res, device, name}>
function broadcast(wsId, msg, exceptDevice) {
  const set = clients.get(wsId);
  if (!set) return;
  const data = `data: ${JSON.stringify(msg)}\n\n`;
  for (const c of set) if (c.device !== exceptDevice) c.res.write(data);
}
function presence(wsId) {
  const m = new Map();
  for (const c of clients.get(wsId) || []) m.set(c.device, { device: c.device, name: c.name });
  return [...m.values()];
}
setInterval(() => { for (const set of clients.values()) for (const c of set) c.res.write(': ping\n\n'); }, 20000);

// ---------- core: apply ops with conflict detection ----------
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function applyOps(w, ops) {
  const touched = {};
  const newConflicts = [];
  for (const op of ops) {
    if (!op || typeof op.key !== 'string' || typeof op.ts !== 'string') continue;
    if (op.resolves) w.conflicts = w.conflicts.filter((c) => c.id !== op.resolves);
    const cur = w.fields[op.key];
    const entry = { v: op.v, ts: op.ts, dev: op.dev, devName: op.devName };
    // Concurrent = the writer edited a version of the field that is no longer current,
    // the current version came from a different device, and the values actually differ.
    const concurrent = !op.resolves && cur && (op.base ?? null) !== cur.ts && cur.dev !== op.dev && !same(cur.v, op.v);
    if (!cur || op.ts > cur.ts) {
      w.fields[op.key] = entry;
      touched[op.key] = entry;
      if (concurrent) newConflicts.push(mkConflict(op.key, entry, cur));
    } else {
      touched[op.key] = cur; // op lost last-writer-wins
      if (concurrent) newConflicts.push(mkConflict(op.key, cur, entry));
    }
  }
  for (const c of newConflicts) {
    w.conflicts = w.conflicts.filter((x) => x.key !== c.key);
    w.conflicts.push(c);
  }
  return { touched, newConflicts };
}
function mkConflict(key, winner, loser) {
  return { id: crypto.randomUUID().slice(0, 8), key, a: winner, b: loser, at: Date.now() };
}

// ---------- http helpers ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 2e6) { reject(new Error('payload too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
};
function serveStatic(res, pathname) {
  const p = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const wsId = (url.searchParams.get('ws') || 'demo').replace(/[^\w-]/g, '').slice(0, 40) || 'demo';
  const device = (url.searchParams.get('device') || '').slice(0, 60);
  const name = (url.searchParams.get('name') || device).slice(0, 40);

  if (!url.pathname.startsWith('/api/')) return serveStatic(res, url.pathname);

  // Latency probe for the client's connection forecast. `delay` lets the demo simulate degradation.
  if (req.method === 'GET' && url.pathname === '/api/ping') {
    const d = Math.min(Math.max(+url.searchParams.get('delay') || 0, 0), 5000);
    return setTimeout(() => json(res, 200, { t: Date.now() }), d);
  }
  // LAN addresses so the hand-off QR code works on a phone on the same Wi-Fi.
  if (req.method === 'GET' && url.pathname === '/api/info') return json(res, 200, { lan: lanIps(), port: PORT });

  try {
    const w = getWs(wsId);

    if (req.method === 'GET' && url.pathname === '/api/state') {
      return json(res, 200, { fields: w.fields, sessions: w.sessions, conflicts: w.conflicts, role: w.role, presence: presence(wsId), now: Date.now() });
    }

    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write('retry: 2000\n\n');
      if (!clients.has(wsId)) clients.set(wsId, new Set());
      const c = { res, device, name };
      clients.get(wsId).add(c);
      broadcast(wsId, { type: 'presence', presence: presence(wsId) });
      req.on('close', () => {
        clients.get(wsId)?.delete(c);
        broadcast(wsId, { type: 'presence', presence: presence(wsId) });
      });
      return;
    }

    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' });
    const body = await readBody(req);

    if (url.pathname === '/api/ops') {
      const ops = Array.isArray(body.ops) ? body.ops.slice(0, 2000) : [];
      // Permission enforcement happens on the server, never only in the UI.
      if (w.role !== 'editor' && ops.some((o) => !o.resolves)) {
        return json(res, 403, { error: 'Viewer role cannot modify dashboards', role: w.role });
      }
      const { touched, newConflicts } = applyOps(w, ops);
      persist();
      broadcast(wsId, { type: 'fields', fields: touched, devName: body.deviceName || name, from: device });
      broadcast(wsId, { type: 'conflicts', conflicts: w.conflicts });
      return json(res, 200, { fields: touched, conflicts: newConflicts, allConflicts: w.conflicts });
    }

    if (url.pathname === '/api/session') {
      const s = body.session;
      if (!s || typeof s !== 'object' || s.deviceId !== device) return json(res, 400, { error: 'bad session' });
      if (JSON.stringify(s).length > 500000) return json(res, 413, { error: 'session too large' });
      s.receivedAt = Date.now();
      w.sessions[device] = s;
      persist();
      broadcast(wsId, { type: 'session', session: s }, device);
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/api/handoff') {
      broadcast(wsId, { type: 'handoff', from: String(body.from || ''), to: device, toName: String(body.toName || name) });
      return json(res, 200, { ok: true });
    }

    if (url.pathname === '/api/role') {
      if (!['editor', 'viewer'].includes(body.role)) return json(res, 400, { error: 'bad role' });
      w.role = body.role;
      persist();
      broadcast(wsId, { type: 'role', role: w.role, by: name });
      return json(res, 200, { role: w.role });
    }

    if (url.pathname === '/api/reset') {
      db.workspaces[wsId] = seed();
      persist();
      broadcast(wsId, { type: 'reset' });
      return json(res, 200, { ok: true });
    }

    return json(res, 404, { error: 'not found' });
  } catch (e) {
    return json(res, 400, { error: String(e.message || e) });
  }
});

function lanIps() {
  const nets = require('os').networkInterfaces();
  return Object.values(nets).flat().filter((n) => n && n.family === 'IPv4' && !n.internal).map((n) => n.address);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`StateSync running:\n  http://localhost:${PORT}`);
  for (const ip of lanIps()) console.log(`  http://${ip}:${PORT}   <- open this on your phone/tablet (same Wi-Fi)`);
});
