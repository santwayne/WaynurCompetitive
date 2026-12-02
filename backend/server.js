import dotenv from 'dotenv';
import { createApp } from './app.js';
import { runMonthlyProgress } from './services/approvals.js';

dotenv.config();
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  console.error('JWT_SECRET must be set (32+ characters). Refusing to start.');
  process.exit(1);
}
const port = Number(process.env.PORT) || 4100;
createApp().listen(port, () => console.log(`Waynur Competitive API on :${port}`));

// Monthly progress reports: from 10:00 IST on the 1st (retried up to the 5th
// in case the server was down), last month's report for every batch goes to
// its teacher on WhatsApp for OK. Each batch gets one report per month, so
// checking every 30 minutes never sends twice. PROGRESS_REPORTS=off disables.
if (process.env.PROGRESS_REPORTS !== 'off') {
  let running = false;
  const tick = async () => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    if (running || ist.getUTCDate() > 5 || ist.getUTCHours() < 10) return;
    running = true;
    try {
      const istNow = new Date(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate());
      const r = await runMonthlyProgress(istNow);
      const made = r.batches.filter((b) => b.approval_id && !b.already).length;
      if (made) console.log(`[progress] ${r.month}: ${made} report(s) sent to teachers for OK`);
    } catch (err) {
      console.error('[progress] monthly run failed:', err.message);
    } finally {
      running = false;
    }
  };
  setInterval(tick, 30 * 60 * 1000).unref();
  setTimeout(tick, 60 * 1000).unref();
}

// Short WhatsApp links: drop ones that expired more than 30 days ago (kept a
// while so the log can still say "expired" instead of "not valid").
import('./config/db.js').then(({ default: pool }) => {
  const sweep = () => pool.query(`DELETE FROM magic_links WHERE expires_at < now() - interval '30 days'`).catch(() => {});
  setInterval(sweep, 24 * 3600 * 1000).unref();
  setTimeout(sweep, 5 * 60 * 1000).unref();
});
