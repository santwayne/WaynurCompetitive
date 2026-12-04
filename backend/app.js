import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import centreRoutes from './routes/centre.js';
import syllabusRoutes from './routes/syllabus.js';
import testRoutes from './routes/tests.js';
import studentRoutes from './routes/student.js';
import adminRoutes from './routes/admin.js';
import whatsappRoutes from './routes/whatsapp.js';
import classRoutes from './routes/classes.js';
import brandingRoutes from './routes/branding.js';

// The Express app without listen(), so tests can drive it directly.
export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // behind nginx: real client IP for the rate limits
  // API answers are never cached (browser, app WebView or a proxy): a list
  // must show an edit the moment it is saved.
  app.set('etag', false);
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  // Logo images set their own caching (routes/branding.js).
  app.use('/api/branding', brandingRoutes);
  const origins = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  app.use(cors(origins.length ? { origin: origins } : undefined));
  // CSV imports come as JSON strings. rawBody is kept for the WhatsApp
  // webhook signature check (Meta signs the exact bytes).
  // A register photo (attendance) or a syllabus file can be up to ~6 MB as base64, a logo
  // (2 MB file) about 2.7 MB; everything else 2 MB.
  const bigJson = express.json({ limit: '8mb' });
  const json = express.json({ limit: '2mb', verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/whatsapp/')) req.rawBody = buf; } });
  app.use((req, res, next) => (/\/attendance\/read-photo$|\/syllabus\/read-file$|^\/api\/centre\/logo$/.test(req.path) ? bigJson : json)(req, res, next));

  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.use('/api/auth', authRoutes);
  app.use('/api/centre', centreRoutes);
  app.use('/api/syllabus', syllabusRoutes);
  app.use('/api/tests', testRoutes);
  app.use('/api/student', studentRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/whatsapp', whatsappRoutes);
  app.use('/api/classes', classRoutes);

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'File too large (max 2 MB)' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });
  return app;
}
