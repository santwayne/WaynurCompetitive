import pool from '../config/db.js';
import { bad } from './util.js';

// White-label branding: each centre's own logo, shown after login with
// "Powered by Waynur Competitive" under it. Before login the app shows only
// Waynur Competitive branding, so nothing here is used on the login pages.

export const LOGO_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/svg+xml'];

// The real file type from its first bytes, so a renamed file is caught.
function sniff(buf) {
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  const head = buf.subarray(0, 1024).toString('utf8').replace(/^﻿/, '').trimStart().toLowerCase();
  if (head.startsWith('<svg') || ((head.startsWith('<?xml') || head.startsWith('<!--')) && head.includes('<svg'))) return 'image/svg+xml';
  return null;
}

// An SVG is a document that can carry scripts. Logos never need them, so any
// script, event handler, external link or embedded HTML is refused.
function checkSvg(buf) {
  const s = buf.toString('utf8').toLowerCase();
  if (/<script|<foreignobject|<iframe|<embed|<object|\son[a-z]+\s*=|javascript:|<!entity|xlink:href\s*=\s*["']\s*(?!#|data:image\/)|\shref\s*=\s*["']\s*(?!#|data:image\/)/.test(s)) {
    throw bad('This SVG has scripts or links in it. Export a plain SVG, or upload a PNG instead.');
  }
}

/** { dataUrl: "data:image/png;base64,..." } → { mime, data } or a 400. */
export function readLogo(dataUrl) {
  const m = String(dataUrl || '').match(/^data:([a-z+/.-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) throw bad('Choose a PNG, JPG, WEBP or SVG file');
  const data = Buffer.from(m[2], 'base64');
  if (!data.length) throw bad('The file is empty');
  if (data.length > LOGO_MAX_BYTES) throw bad('The logo must be 2 MB or smaller');
  const mime = sniff(data);
  if (!mime) throw bad('Only PNG, JPG, WEBP or SVG files can be used as a logo');
  if (mime === 'image/svg+xml') checkSvg(data);
  return { mime, data };
}

/** Public URL of the centre's logo; ?v= changes on every upload so phones never show an old one. */
export const logoUrl = (centreId, updatedAt) => (updatedAt ? `/api/branding/logo/${centreId}?v=${new Date(updatedAt).getTime()}` : null);

/** Branding for the signed-in user's centre: { name, city, code, logo_url }. */
export async function centreBranding(centreId) {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.city, c.code, l.updated_at AS logo_updated_at
       FROM centres c LEFT JOIN centre_logos l ON l.centre_id = c.id WHERE c.id = $1`, [centreId]);
  const c = rows[0];
  if (!c) return null;
  return { id: c.id, name: c.name, city: c.city, code: c.code, logo_url: logoUrl(c.id, c.logo_updated_at) };
}
