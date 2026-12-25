// Leaderboard API for the croc-review study games.
const http = require('http');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === '1' ? { rejectUnauthorized: false } : false });
const SUBJECTS = /^[a-z0-9-]{2,40}$/;
const hits = new Map();

async function init() {
  await pool.query(`CREATE TABLE IF NOT EXISTS scores (
    subject TEXT NOT NULL, pid TEXT NOT NULL, name TEXT NOT NULL,
    score INTEGER NOT NULL DEFAULT 0, levels INTEGER NOT NULL DEFAULT 0,
    updated TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (subject, pid))`);
}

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
      const r = await pool.query('SELECT pid, name, score, levels, updated FROM scores WHERE subject=$1 ORDER BY score DESC, updated ASC LIMIT $2', [subject, lim]);
      const rows = r.rows.map(x => ({ id: x.pid.slice(0, 6), name: x.name, score: x.score, levels: x.levels }));
      return send(res, 200, { rows });
    }
    if (req.method === 'POST' && url.pathname === '/score') {
      const b = await body(req);
      const subject = String(b.subject || ''), pid = String(b.pid || ''), name = cleanName(b.name);
      const score = Math.trunc(Number(b.score)), levels = Math.trunc(Number(b.levels) || 0);
      if (!SUBJECTS.test(subject) || !/^[a-zA-Z0-9]{12,40}$/.test(pid) || name.length < 2) return send(res, 400, { error: 'bad input' });
      if (!(score >= 0 && score <= 20000) || !(levels >= 0 && levels <= 20)) return send(res, 400, { error: 'bad score' });
      await pool.query(`INSERT INTO scores(subject,pid,name,score,levels) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (subject,pid) DO UPDATE SET name=EXCLUDED.name, score=GREATEST(scores.score,EXCLUDED.score),
        levels=GREATEST(scores.levels,EXCLUDED.levels), updated=now()`, [subject, pid, name, score, levels]);
      const rank = await pool.query('SELECT COUNT(*)::int + 1 AS r FROM scores WHERE subject=$1 AND score > (SELECT score FROM scores WHERE subject=$1 AND pid=$2)', [subject, pid]);
      return send(res, 200, { ok: true, rank: rank.rows[0].r });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: 'server' });
  }
});

init().then(() => server.listen(process.env.PORT || 10000, () => console.log('up')))
  .catch(e => { console.error('init failed', e); process.exit(1); });
