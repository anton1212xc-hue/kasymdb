// Kasym Drop server: accounts, saves, leaderboard, promos, admin. No dependencies (Node 18+).
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const ADMIN = process.env.ADMIN_PASS || 'gver1212';
const DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILE = path.join(DIR, 'db.json');
fs.mkdirSync(DIR, { recursive: true });

let DB = { accts: {}, tok: {}, promos: { KASYM: 500, DROP: 750, VIP: 1000 } };
try { DB = Object.assign(DB, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) {}
let wt = null;
function save() {
  if (wt) return;
  wt = setTimeout(() => {
    wt = null;
    const t = FILE + '.tmp';
    fs.writeFileSync(t, JSON.stringify(DB));
    fs.renameSync(t, FILE);
  }, 800);
}
process.on('SIGTERM', () => { try { fs.writeFileSync(FILE, JSON.stringify(DB)); } catch (e) {} process.exit(0); });

const NR = /^[\wА-Яа-яЁё ]{3,16}$/;
const rid = () => crypto.randomBytes(6).toString('hex');
const hp = (p, s) => crypto.scryptSync(p, s, 32).toString('hex');
const eq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };
const adminTok = new Map(); // token -> expiry
const fails = new Map();    // ip -> [timestamps]

function clean(s) {
  s = s || {};
  const n = (x, m = 1e15) => Math.max(0, Math.min(m, Math.floor(+x || 0)));
  const inv = (Array.isArray(s.inv) ? s.inv : []).slice(0, 300).map(i => ({
    id: +i.id || 0, n: String(i.n || '').slice(0, 40), r: n(i.r, 4), v: n(i.v), h: n(i.h, 360), u: n(i.u, 99)
  }));
  return {
    b: n(s.b), inv, pl: n(s.pl, 1e4), al: n(s.al, 1e4), cc: n(s.cc), op: n(s.op), gp: n(s.gp),
    bd: s.bd && typeof s.bd === 'object' ? { n: String(s.bd.n || '').slice(0, 40), v: n(s.bd.v) } : null
  };
}
const worth = a => a.st.b + a.st.inv.reduce((x, i) => x + i.v, 0);
const me = a => ({ pid: a.pid, nick: a.nick, st: a.st, gifts: a.gifts });
const nickTaken = (nk, except) => Object.values(DB.accts).some(a => a.nk === nk && a.pid !== except);

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise((ok, no) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 600000) { no(new Error('big')); req.destroy(); } });
    req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); } });
    req.on('error', no);
  });
}
const authed = req => DB.accts[DB.tok[req.headers['x-token']]];
const isAdmin = req => { const t = req.headers['x-admin'], e = adminTok.get(t); return !!e && e > Date.now(); };

const routes = {
  async register(req, res, b) {
    const nick = String(b.nick || '').trim(), pass = String(b.pass || '');
    if (!NR.test(nick)) return send(res, 400, { e: 'Ник: 3–16 букв, цифр или _' });
    if (pass.length < 6 || pass.length > 64) return send(res, 400, { e: 'Пароль от 6 символов' });
    const nk = nick.toLowerCase();
    if (nickTaken(nk)) return send(res, 409, { e: 'Этот ник уже занят' });
    let pid; do { pid = String(100000 + crypto.randomInt(900000)); } while (DB.accts[pid]);
    const salt = rid();
    const a = { pid, nick, nk, salt, hash: hp(pass, salt), st: clean(b.st), used: [], gifts: [], created: Date.now() };
    if (!b.st) a.st.b = 150;
    DB.accts[pid] = a;
    const token = crypto.randomBytes(24).toString('hex');
    DB.tok[token] = pid; save();
    send(res, 200, { token, me: me(a) });
  },
  async login(req, res, b) {
    const a = Object.values(DB.accts).find(x => x.nk === String(b.nick || '').trim().toLowerCase());
    if (!a || !eq(hp(String(b.pass || ''), a.salt), a.hash)) return send(res, 401, { e: 'Неверный ник или пароль' });
    const token = crypto.randomBytes(24).toString('hex');
    DB.tok[token] = a.pid; save();
    send(res, 200, { token, me: me(a) });
  },
  async me(req, res) { const a = authed(req); if (!a) return send(res, 401, { e: 'Нужен вход' }); send(res, 200, { me: me(a) }); },
  async save(req, res, b) {
    const a = authed(req); if (!a) return send(res, 401, { e: 'Нужен вход' });
    a.st = clean(b.st);
    if (Array.isArray(b.ack)) a.gifts = a.gifts.filter(g => !b.ack.includes(g.id));
    a.last = Date.now(); save();
    send(res, 200, { ok: 1 });
  },
  async poll(req, res) {
    const a = authed(req); if (!a) return send(res, 401, { e: 'Нужен вход' });
    const top = Object.values(DB.accts).map(x => ({ pid: x.pid, nick: x.nick, w: worth(x), op: x.st.op }))
      .sort((p, q) => q.w - p.w).slice(0, 50);
    send(res, 200, { top, gifts: a.gifts });
  },
  async nick(req, res, b) {
    const a = authed(req); if (!a) return send(res, 401, { e: 'Нужен вход' });
    const nick = String(b.nick || '').trim();
    if (!NR.test(nick)) return send(res, 400, { e: 'Ник: 3–16 букв, цифр или _' });
    if (nickTaken(nick.toLowerCase(), a.pid)) return send(res, 409, { e: 'Этот ник уже занят' });
    a.nick = nick; a.nk = nick.toLowerCase(); save();
    send(res, 200, { ok: 1 });
  },
  async promo(req, res, b) {
    const a = authed(req); if (!a) return send(res, 401, { e: 'Нужен вход' });
    const c = String(b.code || '').trim().toUpperCase(), amt = DB.promos[c];
    if (!amt) return send(res, 404, { e: 'Неверный промокод' });
    if (a.used.includes(c)) return send(res, 400, { e: 'Код уже использован' });
    a.used.push(c); a.st.b += amt; save();
    send(res, 200, { amt });
  },
  async alogin(req, res, b) {
    const ip = req.socket.remoteAddress, now = Date.now();
    const f = (fails.get(ip) || []).filter(t => now - t < 60000);
    if (f.length >= 8) return send(res, 429, { e: 'Слишком много попыток, подожди минуту' });
    if (!eq(crypto.createHash('sha256').update(String(b.pw || '')).digest('hex'), crypto.createHash('sha256').update(ADMIN).digest('hex'))) {
      f.push(now); fails.set(ip, f); return send(res, 403, { e: 'Неверный пароль' });
    }
    const t = crypto.randomBytes(24).toString('hex');
    adminTok.set(t, now + 12 * 3600e3);
    send(res, 200, { t });
  },
  async alist(req, res) {
    if (!isAdmin(req)) return send(res, 403, { e: 'Нет доступа' });
    const players = Object.values(DB.accts).map(a => ({ pid: a.pid, nick: a.nick, b: a.st.b, inv: a.st.inv, op: a.st.op, gp: a.st.gp, w: worth(a) }))
      .sort((p, q) => q.w - p.w);
    send(res, 200, { players, promos: DB.promos });
  },
  async agive(req, res, b) {
    if (!isAdmin(req)) return send(res, 403, { e: 'Нет доступа' });
    const a = DB.accts[String(b.pid)], amt = Math.floor(+b.amt);
    if (!a) return send(res, 404, { e: 'Игрок с таким ID не найден' });
    if (!amt || Math.abs(amt) > 1e12) return send(res, 400, { e: 'Неверная сумма' });
    a.gifts.push({ id: rid(), amt, t: Date.now() }); a.gifts = a.gifts.slice(-50); save();
    send(res, 200, { ok: 1 });
  },
  async apromo(req, res, b) {
    if (!isAdmin(req)) return send(res, 403, { e: 'Нет доступа' });
    const c = String(b.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 24), amt = Math.floor(+b.amt);
    if (!c || !(amt > 0) || amt > 1e12) return send(res, 400, { e: 'Неверные данные' });
    DB.promos[c] = amt; save();
    send(res, 200, { ok: 1 });
  },
  async adel(req, res, b) {
    if (!isAdmin(req)) return send(res, 403, { e: 'Нет доступа' });
    delete DB.promos[String(b.code)]; save();
    send(res, 200, { ok: 1 });
  }
};

http.createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0];
    if (req.method === 'POST' && url.startsWith('/api/')) {
      const h = routes[url.slice(5)];
      if (!h) return send(res, 404, { e: 'Не найдено' });
      return await h(req, res, await readBody(req));
    }
    if (req.method === 'GET' && (url === '/' || url === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end(fs.readFileSync(path.join(__dirname, 'public', 'index.html')));
    }
    if (url === '/healthz') { res.writeHead(200); return res.end('ok'); }
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    send(res, 400, { e: 'Ошибка запроса' });
  }
}).listen(PORT, () => console.log('Kasym Drop: http://localhost:' + PORT));
