import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { Repo } from './repo.ts';
import { Scheduler } from './scheduler.ts';
import { buildApp, VERSION } from './api.ts';
import { BrowserPool } from './checker/browser.ts';
import { Alerter, ntfySender } from './alerts.ts';
import { checkUrl, searchUrl } from './checker/check.ts';
import { Finder } from './finder.ts';
import { Watchdog } from './watchdog.ts';
import { Backups } from './backups.ts';
import { AutoFinder } from './autofind.ts';
import { homeStoreHook } from './homestores.ts';
import { WeeklySummary } from './summary.ts';
import { SaleStart } from './salestart.ts';
import { SaleReports } from './salereport.ts';

const cfg = loadConfig();
const db = openDb(cfg.DB_PATH);
const repo = new Repo(db);
const pool = new BrowserPool(60_000, homeStoreHook(db));
const check = (url: string) => checkUrl(pool, url, { navTimeoutMs: cfg.NAV_TIMEOUT_SECONDS * 1000 });
const search = (url: string) => searchUrl(pool, url, { navTimeoutMs: cfg.NAV_TIMEOUT_SECONDS * 1000 });

let scheduler: Scheduler | undefined;
let alerter: Alerter | undefined;
let finder: Finder | undefined;
let watchdog: Watchdog | undefined;
let backups: Backups | undefined;
let summary: WeeklySummary | undefined;
const app = buildApp({ cfg, repo, scheduler: () => scheduler!, alerter: () => alerter!, finder: () => finder!, watchdog: () => watchdog!, backups: () => backups!, summary: () => summary!, logger: { level: cfg.LOG_LEVEL } });
alerter = new Alerter(repo, cfg, ntfySender(cfg), app.log);
scheduler = new Scheduler(repo, cfg, check, app.log, (ev) => alerter!.onCheck(ev).then(() => {}));
// Finds share the scheduler's per-domain slots, so they can't hammer a store or hold up due checks.
finder = new Finder({ repo, cfg, acquire: (d) => scheduler!.tryAcquire(d), search, check, alerter: () => alerter!, log: app.log });
// The checker's own health, and nightly backups; both look in once a minute.
const sendNow = (a: Parameters<Alerter['sendNow']>[0]) => alerter!.sendNow(a);
watchdog = new Watchdog(repo, cfg, () => pool.health(), sendNow, app.log);
alerter.setHoldBroken(() => watchdog!.holdBroken());
backups = new Backups(repo, cfg, sendNow, app.log);
const autoFinder = new AutoFinder(repo, cfg, () => finder!, app.log);
summary = new WeeklySummary(repo, cfg, { health: () => watchdog!.state(), backup: () => backups!.status() }, sendNow, app.log);
const saleStart = new SaleStart(repo, cfg, sendNow, app.log);
const saleReports = new SaleReports(repo, cfg, sendNow, app.log);
const maintenance = setInterval(() => {
  void watchdog!.tick().catch((e) => app.log.error(e));
  void backups!.tick().catch((e) => app.log.error(e));
  try { autoFinder.tick(); } catch (e) { app.log.error(e); }
  void summary!.tick().catch((e) => app.log.error(e));
  void saleStart.tick().catch((e) => app.log.error(e));
  void saleReports.tick().catch((e) => app.log.error(e));
}, 60_000);
// Alerts ntfy didn't accept (e.g. it was restarting) are retried every 5 minutes.
const redeliver = setInterval(() => void alerter!.redeliver().catch((e) => app.log.error(e)), 5 * 60_000);

await app.listen({ port: cfg.PORT, host: cfg.HOST });
app.log.info({ version: VERSION, items: repo.items().length, scheduler: cfg.SCHEDULER, ntfy: `${cfg.NTFY_URL}/${cfg.NTFY_TOPIC}`, publicUrl: cfg.PUBLIC_URL ?? null, backups: cfg.BACKUP_KEEP ? `${cfg.BACKUP_DIR}, ${cfg.BACKUP_TIME} ${cfg.BACKUP_TIMEZONE}, keep ${cfg.BACKUP_KEEP}` : 'off', autoFind: cfg.FIND_EVERY_DAYS ? `every ${cfg.FIND_EVERY_DAYS} days, 01:00-05:00 ${cfg.TIMEZONE}` : 'off', summary: cfg.SUMMARY === 'on' ? `${cfg.SUMMARY_DAY} ${cfg.SUMMARY_TIME} ${cfg.TIMEZONE}` : 'off', debug: cfg.DEBUG === '1' }, 'pricewatch started');
if (cfg.SCHEDULER === 'on') scheduler.start();
finder.resume();

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    app.log.info({ sig }, 'shutting down');
    clearInterval(redeliver);
    clearInterval(maintenance);
    await finder!.stop();
    await scheduler!.stop();
    await app.close();
    await pool.close();
    db.close();
    process.exit(0);
  });
}
