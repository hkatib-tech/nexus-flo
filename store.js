// Where accounts and portfolios are saved.
// - If DATABASE_URL is set (a free Postgres from Neon, Supabase, Render...), everything is
//   kept in the database and survives restarts and redeploys.
// - Otherwise it falls back to JSON files in ./data, which Render's free plan wipes
//   whenever the site restarts.
const fs   = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');

function fileStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const file = key => path.join(DATA_DIR, key.replace(/[^a-z0-9._-]/gi, '_') + '.json');
  return {
    kind: 'files (wiped on restart)',
    async get(key) {
      try { return JSON.parse(fs.readFileSync(file(key), 'utf8')); } catch { return null; }
    },
    async set(key, value) { fs.writeFileSync(file(key), JSON.stringify(value)); },
    async del(key) { try { fs.unlinkSync(file(key)); } catch {} },
    async list(prefix) {
      return fs.readdirSync(DATA_DIR).filter(f => f.startsWith(prefix) && f.endsWith('.json'))
        .map(f => { try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8')); } catch { return null; } })
        .filter(Boolean);
    },
    async init() {},
  };
}

function pgStore(url) {
  const { Pool } = require('pg');
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false }, max: 5 });
  return {
    kind: 'Postgres database',
    async init() {
      await pool.query('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())');
    },
    async get(key) {
      const r = await pool.query('SELECT value FROM kv WHERE key = $1', [key]);
      return r.rows[0]?.value ?? null;
    },
    async set(key, value) {
      await pool.query(
        'INSERT INTO kv (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()',
        [key, JSON.stringify(value)]
      );
    },
    async del(key) { await pool.query('DELETE FROM kv WHERE key = $1', [key]); },
    async list(prefix) {
      const like = prefix.replace(/[\\%_]/g, m => '\\' + m) + '%';
      const r = await pool.query('SELECT value FROM kv WHERE key LIKE $1', [like]);
      return r.rows.map(x => x.value);
    },
  };
}

const store = process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : fileStore();

module.exports = {
  kind: store.kind,
  init: () => store.init(),
  getUser:       id => store.get(`user_${id}`),
  saveUser:      user => store.set(`user_${user.id}`, user),
  getPortfolio:  id => store.get(`portfolio_${id}`),
  savePortfolio: (id, p) => store.set(`portfolio_${id}`, p),
  listUsers:     () => store.list('user_'),
  deleteAccount: async id => { await store.del(`user_${id}`); await store.del(`portfolio_${id}`); },
  getMeta:       key => store.get(`meta_${key}`),
  setMeta:       (key, v) => store.set(`meta_${key}`, v),
};
