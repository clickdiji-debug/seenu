// Content Dost API — Vercel serverless function.
// Storage: Upstash Redis / Vercel KV REST (KV_REST_API_URL + KV_REST_API_TOKEN,
// or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN). One JSON document key.
// Accounts, 15-day trials, owner-granted access and the private #admin dashboard.
// PINs and reset codes are stored only as salted hashes and never returned.
const crypto = require('crypto');
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = 'contentdost:v1';
const DAY = 864e5;
const empty = () => ({ adminPinHash: null, accounts: [], sessions: {} });

async function redis(cmd) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error('storage ' + r.status);
  return (await r.json()).result;
}
async function load() { const v = await redis(['GET', KEY]); return v ? JSON.parse(v) : empty(); }
async function save(db) { await redis(['SET', KEY, JSON.stringify(db)]); }

const clean = (s, n = 200) => String(s ?? '').slice(0, n).trim();
const emailOf = (s) => clean(s, 120).toLowerCase();
const hash = (salt, s) => crypto.createHash('sha256').update('contentdost:' + salt + ':' + String(s)).digest('hex');
const tokenHash = (t) => crypto.createHash('sha256').update('contentdost-token:' + String(t)).digest('hex');
function same(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}
function newSession(db, who) {
  const token = crypto.randomBytes(24).toString('hex');
  db.sessions[tokenHash(token)] = { ...who, exp: Date.now() + 30 * DAY };
  return token;
}
function sessionOf(db, token) {
  if (!token) return null;
  const s = db.sessions[tokenHash(token)];
  return s && s.exp > Date.now() ? s : null;
}
const hasAccess = (a) => !!a && !a.locked && (a.accessGranted || a.trialEnd > Date.now());
function publicUser(a) {
  return {
    name: a.name, email: a.email, createdAt: a.createdAt, trialEnd: a.trialEnd,
    accessGranted: !!a.accessGranted, locked: !!a.locked, hasAccess: hasAccess(a),
    trialDaysLeft: Math.max(0, Math.ceil((a.trialEnd - Date.now()) / DAY)),
  };
}
function resetCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 8; i++) out += chars[crypto.randomInt(chars.length)];
  if (!/[A-Z]/.test(out)) out = 'K' + out.slice(1);
  if (!/[0-9]/.test(out)) out = out.slice(0, 7) + '7';
  return out;
}
const validPin = (p) => /^[A-Za-z0-9]{4,12}$/.test(String(p || ''));

module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (!URL_ || !TOKEN) return res.status(503).json({ error: 'storage_not_connected' });
  try {
    const db = await load();
    if (!db.accounts) db.accounts = [];
    if (!db.sessions) db.sessions = {};
    // prune expired sessions
    for (const k of Object.keys(db.sessions)) if (db.sessions[k].exp <= Date.now()) delete db.sessions[k];
    if (req.method === 'GET') return res.json({ ok: true, pinSet: !!db.adminPinHash });
    if (req.method !== 'POST') return res.status(405).json({ error: 'method_not_allowed' });

    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const sess = sessionOf(db, b.token);
    const isAdmin = !!(sess && sess.admin);
    const needAdmin = () => { if (!isAdmin) { res.status(401).json({ error: 'admin_login_needed' }); return true; } return false; };
    const find = (email) => db.accounts.find((a) => a.email === email);

    switch (b.action) {
      case 'signup': {
        const name = clean(b.name, 80), email = emailOf(b.email);
        if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'Enter your name and a correct email.' });
        if (!validPin(b.pin)) return res.status(400).json({ error: 'PIN must be 4 to 12 letters or numbers.' });
        if (find(email)) return res.status(409).json({ error: 'This email is already registered. Please login.' });
        const a = {
          id: crypto.randomBytes(6).toString('hex'), name, email,
          pinHash: hash(email, b.pin), createdAt: Date.now(),
          trialEnd: Date.now() + 15 * DAY, accessGranted: false, locked: false, resetCodeHash: null,
        };
        db.accounts.unshift(a);
        const token = newSession(db, { email });
        await save(db);
        return res.json({ ok: true, token, user: publicUser(a) });
      }
      case 'login': {
        const email = emailOf(b.email), a = find(email);
        if (!a || !same(hash(email, b.pin || ''), a.pinHash)) return res.status(401).json({ error: 'Email or PIN is wrong.' });
        if (a.locked) return res.status(403).json({ error: 'Your account is locked. Please contact Content Dost on WhatsApp.', user: publicUser(a) });
        const token = newSession(db, { email });
        await save(db);
        return res.json({ ok: true, token, user: publicUser(a) });
      }
      case 'resetWithCode': {
        const email = emailOf(b.email), a = find(email);
        const code = clean(b.code, 20).toUpperCase();
        if (!a || !a.resetCodeHash || !same(hash(email, code), a.resetCodeHash)) return res.status(401).json({ error: 'Email or reset code is wrong.' });
        if (!validPin(b.newPin)) return res.status(400).json({ error: 'New PIN must be 4 to 12 letters or numbers.' });
        a.pinHash = hash(email, b.newPin); a.resetCodeHash = null; a.locked = false;
        const token = newSession(db, { email });
        await save(db);
        return res.json({ ok: true, token, user: publicUser(a) });
      }
      case 'me': {
        if (!sess || sess.admin) return res.status(401).json({ error: 'login_needed' });
        const a = find(sess.email);
        if (!a) return res.status(401).json({ error: 'login_needed' });
        return res.json({ ok: true, user: publicUser(a) });
      }
      case 'logout': {
        if (b.token) delete db.sessions[tokenHash(b.token)];
        await save(db);
        return res.json({ ok: true });
      }
      case 'adminSetup': { // first time only: owner sets the admin PIN at #admin
        if (db.adminPinHash) return res.status(409).json({ error: 'pin_already_set' });
        if (!validPin(b.pin)) return res.status(400).json({ error: 'Admin PIN must be 4 to 12 letters or numbers.' });
        db.adminPinHash = hash('admin', b.pin);
        const token = newSession(db, { admin: true });
        await save(db);
        return res.json({ ok: true, token });
      }
      case 'adminLogin': {
        if (!db.adminPinHash) return res.status(409).json({ error: 'pin_not_set' });
        if (!same(hash('admin', b.pin || ''), db.adminPinHash)) return res.status(401).json({ error: 'wrong_pin' });
        const token = newSession(db, { admin: true });
        await save(db);
        return res.json({ ok: true, token });
      }
      case 'adminData': {
        if (needAdmin()) return;
        return res.json({ ok: true, users: db.accounts.map(publicUser) });
      }
      case 'adminAction': {
        if (needAdmin()) return;
        const a = find(emailOf(b.email));
        if (!a) return res.status(404).json({ error: 'User not found.' });
        let code = null;
        if (b.op === 'lock') a.locked = true;
        else if (b.op === 'unlock') a.locked = false;
        else if (b.op === 'grant') { a.accessGranted = true; a.locked = false; }
        else if (b.op === 'revoke') a.accessGranted = false;
        else if (b.op === 'extend') a.trialEnd = Math.max(a.trialEnd, Date.now()) + 15 * DAY;
        else if (b.op === 'reset') { code = resetCode(); a.resetCodeHash = hash(a.email, code); }
        else if (b.op === 'delete') db.accounts = db.accounts.filter((x) => x.email !== a.email);
        else return res.status(400).json({ error: 'unknown op' });
        await save(db);
        // code is shown to the owner once, here only; only its hash is stored
        return res.json({ ok: true, code, users: db.accounts.map(publicUser) });
      }
      default: return res.status(400).json({ error: 'unknown action' });
    }
  } catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
};
