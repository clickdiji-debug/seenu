// CreatorSetu API — Vercel serverless function.
// Storage: Upstash Redis / Vercel KV REST (env: KV_REST_API_URL + KV_REST_API_TOKEN
// or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN). One JSON document key.
const crypto = require('crypto');
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
const KEY = 'creatorsetu:v1';
const empty = () => ({ pinHash: null, creators: [], campaigns: [], applications: [], testimonials: [], sessions: {} });
async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) });
  if (!r.ok) throw new Error('storage ' + r.status);
  return (await r.json()).result;
}
async function load() { const v = await redis(['GET', KEY]); return v ? JSON.parse(v) : empty(); }
async function save(db) { await redis(['SET', KEY, JSON.stringify(db)]); }
const hash = (s) => crypto.createHash('sha256').update('creatorsetu:' + s).digest('hex');
const id = () => crypto.randomBytes(6).toString('hex');
const clean = (s, n=200) => String(s ?? '').slice(0, n).trim();
const cleanInsta = (s) => clean(s, 60).replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#\s]/)[0];
function publicView(db) {
  return {
    creators: db.creators.map(({ phone, whatsapp, instagram, ...c }) => c),
    campaigns: db.campaigns.map(({ phone, whatsapp, instagram, ...c }) => c),
    testimonials: db.testimonials.filter(t => t.status === 'approved'),
    pinSet: !!db.pinHash,
  };
}
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (!URL_ || !TOKEN) return res.status(503).json({ error: 'storage_not_connected' });
  try {
    const db = await load();
    if (req.method === 'GET') return res.json(publicView(db));
    const b = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const isAdmin = b.token && db.sessions[b.token] && db.sessions[b.token] > Date.now();
    const needAdmin = () => { if (!isAdmin) { res.status(401).json({ error: 'admin_login_needed' }); return true; } return false; };
    switch (b.action) {
      case 'joinCreator': {
        const c = { id: id(), name: clean(b.name, 80), instagram: cleanInsta(b.instagram), followers: clean(b.followers, 30), category: clean(b.category, 80), city: clean(b.city, 40), price: clean(b.price, 30), phone: clean(b.phone, 20), createdAt: Date.now() };
        if (!c.name || !c.phone || !c.instagram) return res.status(400).json({ error: 'name, Instagram ID and phone needed' });
        db.creators.unshift(c); await save(db); return res.json({ ok: true });
      }
      case 'postCampaign': {
        const c = { id: id(), brand: clean(b.brand, 80), category: clean(b.category, 80), city: clean(b.city, 40), budget: clean(b.budget, 30), details: clean(b.details, 500), phone: clean(b.phone, 20), createdAt: Date.now() };
        if (!c.brand || !c.phone) return res.status(400).json({ error: 'brand and phone needed' });
        db.campaigns.unshift(c); await save(db); return res.json({ ok: true });
      }
      case 'apply': {
        const a = { id: id(), campaignId: clean(b.campaignId, 30), name: clean(b.name, 80), instagram: cleanInsta(b.instagram), phone: clean(b.phone, 20), price: clean(b.price, 30), step: 'Applied', createdAt: Date.now() };
        if (!a.name || !a.phone) return res.status(400).json({ error: 'name and phone needed' });
        db.applications.unshift(a); await save(db); return res.json({ ok: true });
      }
      case 'addTestimonial': {
        const t = { id: id(), name: clean(b.name, 80), role: ['Brand','Creator','Video Editor'].includes(b.role) ? b.role : 'Creator', stars: Math.min(5, Math.max(1, +b.stars || 5)), text: clean(b.text, 500), status: 'pending', createdAt: Date.now() };
        if (!t.name || !t.text) return res.status(400).json({ error: 'name and review needed' });
        db.testimonials.unshift(t); await save(db); return res.json({ ok: true, pending: true });
      }
      case 'adminSetup': { // first time only: Srinivas sets PIN
        if (db.pinHash) return res.status(409).json({ error: 'pin_already_set' });
        if (!/^\d{4,6}$/.test(b.pin || '')) return res.status(400).json({ error: 'PIN must be 4-6 digits' });
        db.pinHash = hash(b.pin); const token = id() + id(); db.sessions[token] = Date.now() + 7 * 864e5;
        await save(db); return res.json({ ok: true, token });
      }
      case 'adminLogin': {
        if (!db.pinHash) return res.status(409).json({ error: 'pin_not_set' });
        if (hash(b.pin || '') !== db.pinHash) return res.status(401).json({ error: 'wrong_pin' });
        const token = id() + id(); db.sessions[token] = Date.now() + 7 * 864e5;
        await save(db); return res.json({ ok: true, token });
      }
      case 'adminData': if (needAdmin()) return; return res.json({ creators: db.creators, campaigns: db.campaigns, applications: db.applications, testimonials: db.testimonials });
      case 'setStep': {
        if (needAdmin()) return;
        const a = db.applications.find(x => x.id === b.id); if (!a) return res.status(404).json({ error: 'not found' });
        a.step = clean(b.step, 30); await save(db); return res.json({ ok: true });
      }
      case 'reviewTestimonial': {
        if (needAdmin()) return;
        const t = db.testimonials.find(x => x.id === b.id); if (!t) return res.status(404).json({ error: 'not found' });
        t.status = b.approve ? 'approved' : 'rejected'; await save(db); return res.json({ ok: true });
      }
      case 'deleteItem': {
        if (needAdmin()) return;
        for (const k of ['creators', 'campaigns', 'applications', 'testimonials']) db[k] = db[k].filter(x => x.id !== b.id);
        await save(db); return res.json({ ok: true });
      }
      default: return res.status(400).json({ error: 'unknown action' });
    }
  } catch (e) { return res.status(500).json({ error: String(e.message || e) }); }
};
