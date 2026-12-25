// Leaderboard API for the croc-review study games.
const http = require('http');
// In-memory store. Free hosting restarts wipe it, so every game client re-sends
// its own best score each time it opens: the board rebuilds itself.
const DB = new Map(); // subject -> Map(pid -> {name,score,levels,updated})
const SUBJECTS = /^[a-z0-9-]{2,40}$/;
const hits = new Map();

async function init() {}
const board = s => { if (!DB.has(s)) DB.set(s, new Map()); return DB.get(s); };
const sorted = s => [...board(s).entries()].sort((a, b) => b[1].score - a[1].score || a[1].updated - b[1].updated);

function send(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(obj));
}

function limited(ip) {
  const now = Date.now(), w = hits.get(ip) || [];
  const recent = w.filter(t => now - t < 60000);
  recent.push(now); hits.set(ip, recent);
  return recent.length > 40;
}

function body(req) {
  return new Promise((ok, bad) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 2000) { bad(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch (e) { bad(e); } });
  });
}

const cleanName = s => String(s || '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  if (url.pathname === '/healthz') return send(res, 200, { ok: true });
  const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (limited(ip)) return send(res, 429, { error: 'slow down' });
  try {
    if (req.method === 'GET' && url.pathname === '/scores') {
      const subject = url.searchParams.get('subject') || '';
      if (!SUBJECTS.test(subject)) return send(res, 400, { error: 'subject' });
      const lim = Math.min(Math.max(parseInt(url.searchParams.get('limit') || '50', 10) || 50, 1), 100);
      const rows = sorted(subject).slice(0, lim).map(([pid, x]) => ({ id: pid.slice(0, 6), name: x.name, score: x.score, levels: x.levels }));
      return send(res, 200, { rows, total: board(subject).size });
    }
    if (req.method === 'POST' && url.pathname === '/score') {
      const b = await body(req);
      const subject = String(b.subject || ''), pid = String(b.pid || ''), name = cleanName(b.name);
      const score = Math.trunc(Number(b.score)), levels = Math.trunc(Number(b.levels) || 0);
      if (!SUBJECTS.test(subject) || !/^[a-zA-Z0-9]{12,40}$/.test(pid) || name.length < 2) return send(res, 400, { error: 'bad input' });
      if (!(score >= 0 && score <= 20000) || !(levels >= 0 && levels <= 20)) return send(res, 400, { error: 'bad score' });
      const b2 = board(subject);
      if (!b2.has(pid) && b2.size >= 500) return send(res, 400, { error: 'full' });
      const old = b2.get(pid);
      const upd = !old || score > old.score;
      b2.set(pid, { name, score: Math.max(score, old ? old.score : 0), levels: Math.max(levels, old ? old.levels : 0), updated: upd ? Date.now() : old.updated });
      const rank = sorted(subject).findIndex(([p]) => p === pid) + 1;
      return send(res, 200, { ok: true, rank, total: b2.size });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server' });
  }
});

init().then(() => server.listen(process.env.PORT || 10000, () => console.log('up')))
  .catch(e => { console.error('init failed', e); process.exit(1); });
