import { Router } from 'express';
import pool from '../config/db.js';
import { intId, route } from '../services/util.js';

// GET /api/branding/logo/:centreId — the centre's logo image. Public, like a
// logo on a website: <img> tags cannot send the login token. Only the logo
// is served; centres without one get a 404 and the app shows the name instead.
const router = Router();

router.get('/logo/:centreId', route(async (req, res) => {
  const id = intId(req.params.centreId, 'centre');
  const { rows } = await pool.query(
    `SELECT l.mime, l.data FROM centre_logos l JOIN centres c ON c.id = l.centre_id WHERE l.centre_id = $1 AND c.status = 'active'`, [id]);
  if (!rows.length) return res.status(404).json({ error: 'No logo' });
  res.set({
    'Content-Type': rows[0].mime,
    // The URL changes (?v=) on every upload, so it can be cached for long.
    'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    // An SVG opened on its own must never run anything on this site.
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  res.send(rows[0].data);
}));

export default router;
