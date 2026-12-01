import pool from '../config/db.js';
import { decryptSecret, encryptSecret, maskSecret } from './secretBox.js';

// Platform settings set by the Super Admin (table platform_settings).
// Read through a short cache so AI calls don't hit the database each time.
const CACHE_MS = 30 * 1000;
let cache = null;

async function load() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.rows;
  const { rows } = await pool.query('SELECT key, value_enc, value, hint, updated_at FROM platform_settings');
  cache = { at: Date.now(), rows: Object.fromEntries(rows.map((r) => [r.key, r])) };
  return cache.rows;
}

export function clearSettingsCache() {
  cache = null;
}

/** The Claude API key: the one saved in the Super Admin panel, else ANTHROPIC_API_KEY. */
export async function anthropicKey() {
  try {
    const row = (await load()).anthropic_api_key;
    if (row?.value_enc) return { key: decryptSecret(row.value_enc), source: 'panel', hint: row.hint, updated_at: row.updated_at };
  } catch (err) {
    console.error('[settings] could not read the saved Claude key, falling back to the server key:', err.message);
  }
  const env = process.env.ANTHROPIC_API_KEY;
  return env ? { key: env, source: 'server', hint: maskSecret(env), updated_at: null } : { key: null, source: null, hint: null, updated_at: null };
}

/** The Claude model: saved in the panel, else AI_AUTOMATION_MODEL / ASSISTANT_MODEL, else the default. */
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export async function anthropicModel() {
  try {
    const row = (await load()).anthropic_model;
    if (row?.value) return row.value;
  } catch { /* fall through */ }
  return process.env.AI_AUTOMATION_MODEL || process.env.ASSISTANT_MODEL || DEFAULT_MODEL;
}

export async function saveSecret(key, plain, adminId) {
  await pool.query(
    `INSERT INTO platform_settings (key, value_enc, hint, updated_by, updated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (key) DO UPDATE SET value_enc = EXCLUDED.value_enc, hint = EXCLUDED.hint, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, encryptSecret(plain), maskSecret(plain), adminId]);
  clearSettingsCache();
}

export async function saveValue(key, value, adminId) {
  await pool.query(
    `INSERT INTO platform_settings (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [key, value, adminId]);
  clearSettingsCache();
}

export async function removeSetting(key) {
  await pool.query('DELETE FROM platform_settings WHERE key = $1', [key]);
  clearSettingsCache();
}
