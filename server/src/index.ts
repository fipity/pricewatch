import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { Repo } from './repo.ts';
import { Scheduler } from './scheduler.ts';
import { buildApp, VERSION } from './api.ts';
import { BrowserPool } from './checker/browser.ts';
import { Alerter, ntfySender } from './alerts.ts';
import { checkUrl } from './checker/check.ts';

const cfg = loadConfig();
const db = openDb(cfg.DB_PATH);
const repo = new Repo(db);
const pool = new BrowserPool();
const check = (url: string) => checkUrl(pool, url, { navTimeoutMs: cfg.NAV_TIMEOUT_SECONDS * 1000 });

let scheduler: Scheduler | undefined;
let alerter: Alerter | undefined;
const app = buildApp({ cfg, repo, scheduler: () => scheduler!, alerter: () => alerter!, logger: { level: cfg.LOG_LEVEL } });
alerter = new Alerter(repo, cfg, ntfySender(cfg), app.log);
scheduler = new Scheduler(repo, cfg, check, app.log, (ev) => alerter!.onCheck(ev).then(() => {}));
// Alerts ntfy didn't accept (e.g. it was restarting) are retried every 5 minutes.
const redeliver = setInterval(() => void alerter!.redeliver().catch((e) => app.log.error(e)), 5 * 60_000);

await app.listen({ port: cfg.PORT, host: cfg.HOST });
app.log.info({ version: VERSION, items: repo.items().length, scheduler: cfg.SCHEDULER, ntfy: `${cfg.NTFY_URL}/${cfg.NTFY_TOPIC}`, debug: cfg.DEBUG === '1' }, 'pricewatch started');
if (cfg.SCHEDULER === 'on') scheduler.start();

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    app.log.info({ sig }, 'shutting down');
    clearInterval(redeliver);
    await scheduler!.stop();
    await app.close();
    await pool.close();
    db.close();
    process.exit(0);
  });
}
