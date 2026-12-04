// Nightly database backups inside the server: a consistent copy with
// node:sqlite's backup() (safe while checks write), checked with quick_check,
// written to BACKUP_DIR (./backups on the host), keeping the newest
// BACKUP_KEEP automatic copies. Manual copies from scripts/backup.sh have a
// different name and are never deleted here.
import { backup, DatabaseSync } from 'node:sqlite';
import { accessSync, chmodSync, constants, existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Repo } from './repo.ts';
import type { Alert } from './alerts.ts';

type Log = { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };

const AUTO = /^pricewatch-auto-(\d{8})-(\d{6})\.db$/;
const KEY_LAST = 'backup.last';      // { at, file, bytes }
const KEY_ERROR = 'backup.error';    // { at, error } of the latest failure, cleared by a success
const KEY_ATTEMPT = 'backup.attempt'; // local date (YYYY-MM-DD) of the last nightly attempt

// ---------- local time in a time zone ----------

export interface Parts { y: number; m: number; d: number; hh: number; mm: number; ss: number }

export function partsIn(t: Date, tz: string): Parts {
  const f = new Intl.DateTimeFormat('en-AU', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, x.value]));
  return { y: +p.year!, m: +p.month!, d: +p.day!, hh: +p.hour!, mm: +p.minute!, ss: +p.second! };
}
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export const localDate = (p: Parts) => `${p.y}-${pad(p.m)}-${pad(p.d)}`;

/** The instant when it's y-m-d hh:mm in the time zone (DST-aware). */
export function zonedInstant(y: number, m: number, d: number, hh: number, mm: number, tz: string): Date {
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const offset = (t: number) => { const p = partsIn(new Date(t), tz); return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - t; };
  let t = wall - offset(wall);
  t = wall - offset(t);
  return new Date(t);
}

// ---------- backups ----------

export interface BackupInfo { at: string; file: string; bytes: number }

export class Backups {
  private readonly repo: Repo;
  private readonly cfg: Config;
  private readonly alert: (a: Alert) => Promise<unknown>;
  private readonly log: Log;
  private running?: Promise<BackupInfo>;

  constructor(repo: Repo, cfg: Config, alert: (a: Alert) => Promise<unknown>, log: Log) {
    this.repo = repo; this.cfg = cfg; this.alert = alert; this.log = log;
  }

  get enabled() { return this.cfg.BACKUP_KEEP > 0; }
  private get time() { const [h, m] = this.cfg.BACKUP_TIME.split(':').map(Number); return { h: h!, m: m! }; }

  /**
   * Called every minute: back up once a day, at BACKUP_TIME or the first
   * minute after it the server is running (so a server that was off at 03:30
   * still backs up that day). One attempt a day: a failure alerts and waits
   * for tomorrow (or "Back up now").
   */
  async tick(now = new Date()): Promise<BackupInfo | null> {
    if (!this.enabled) return null;
    const p = partsIn(now, this.cfg.BACKUP_TIMEZONE);
    const { h, m } = this.time;
    if (p.hh * 60 + p.mm < h * 60 + m) return null;
    const today = localDate(p);
    if (this.get<string>(KEY_ATTEMPT) === today) return null;
    this.set(KEY_ATTEMPT, today);
    try { return await this.runNow(now); } catch { return null; } // runNow has logged and alerted
  }

  /** Back up now. Alerts (once a day) and throws on failure. */
  async runNow(now = new Date()): Promise<BackupInfo> {
    if (this.running) return this.running;
    this.running = this.copy(now).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async copy(now: Date): Promise<BackupInfo> {
    const dir = this.cfg.BACKUP_DIR;
    const p = partsIn(now, this.cfg.BACKUP_TIMEZONE);
    const file = `pricewatch-auto-${p.y}${pad(p.m)}${pad(p.d)}-${pad(p.hh)}${pad(p.mm)}${pad(p.ss)}.db`;
    const tmp = join(dir, `.${file}.partial`);
    try {
      if (!existsSync(dir)) throw new Error(`${dir} doesn't exist (is ./backups mounted? see README "Backups")`);
      accessSync(dir, constants.W_OK); // (SQLite itself would only say "unable to open database file")
      await backup(this.repo.db, tmp);
      // One self-contained file: the copy inherits WAL mode, which would leave
      // -wal/-shm files beside it once opened. (The server turns WAL back on
      // when it opens a restored copy.) Then a copy that can't be read is no backup.
      const check = new DatabaseSync(tmp);
      check.exec('PRAGMA journal_mode = DELETE');
      const r = check.prepare('PRAGMA quick_check').get() as { quick_check: string };
      check.close();
      if (r.quick_check !== 'ok') throw new Error(`the copy failed its check: ${r.quick_check}`);
      chmodSync(tmp, 0o640);
      renameSync(tmp, join(dir, file));
      const info: BackupInfo = { at: now.toISOString(), file, bytes: statSync(join(dir, file)).size };
      this.set(KEY_LAST, info);
      this.set(KEY_ATTEMPT, localDate(p)); // a backup by hand counts as today's: no second one at the next tick
      this.repo.db.prepare('DELETE FROM settings WHERE key = ?').run(KEY_ERROR);
      const removed = this.rotate();
      this.log.info({ ...info, removed }, 'backup done');
      return info;
    } catch (e) {
      rmSync(tmp, { force: true });
      let msg = (e as Error).message;
      if ((e as NodeJS.ErrnoException).code === 'EACCES' || /EACCES|permission denied/i.test(msg)) {
        msg = `can't write to ${dir}: permission denied (on the host: chmod 2775 backups, and BACKUP_GID in .env is your group, see README "Backups")`;
      }
      this.set(KEY_ERROR, { at: now.toISOString(), error: msg });
      this.log.error({ err: msg }, 'backup failed');
      await this.alert({
        kind: 'backup_failed', itemId: null, dedupeKey: `backup:${localDate(p)}`, priority: 'high',
        title: 'pricewatch backup failed', message: `${msg}\nThe last good backup: ${this.describeLast()}.`, tags: ['floppy_disk', 'warning'],
      }).catch(() => {});
      throw new Error(msg);
    }
  }

  /** Delete automatic backups beyond the newest BACKUP_KEEP. Returns the files removed. */
  rotate(): string[] {
    const auto = readdirSync(this.cfg.BACKUP_DIR).filter((f) => AUTO.test(f)).sort().reverse();
    const old = auto.slice(this.cfg.BACKUP_KEEP);
    for (const f of old) rmSync(join(this.cfg.BACKUP_DIR, f), { force: true });
    return old;
  }

  /** For /api/status and the dashboard. */
  status(now = new Date()) {
    return {
      enabled: this.enabled,
      keep: this.cfg.BACKUP_KEEP,
      last: this.get<BackupInfo>(KEY_LAST) ?? this.newestOnDisk(),
      error: this.get<{ at: string; error: string }>(KEY_ERROR) ?? null,
      nextAt: this.enabled ? this.nextAt(now).toISOString() : null,
    };
  }

  /** After a restore the database doesn't know its own latest backup: the folder does. */
  private newestOnDisk(): BackupInfo | null {
    try {
      const f = readdirSync(this.cfg.BACKUP_DIR).filter((x) => AUTO.test(x)).sort().pop();
      if (!f) return null;
      const st = statSync(join(this.cfg.BACKUP_DIR, f));
      return { at: st.mtime.toISOString(), file: f, bytes: st.size };
    } catch { return null; }
  }

  nextAt(now = new Date()): Date {
    const tz = this.cfg.BACKUP_TIMEZONE;
    const p = partsIn(now, tz);
    const { h, m } = this.time;
    const today = zonedInstant(p.y, p.m, p.d, h, m, tz);
    if (this.get<string>(KEY_ATTEMPT) !== localDate(p)) return today > now ? today : now; // still to do today
    const tomorrow = partsIn(new Date(today.getTime() + 26 * 3_600_000), tz); // the next local day, whatever DST does
    return zonedInstant(tomorrow.y, tomorrow.m, tomorrow.d, h, m, tz);
  }

  private describeLast() {
    const l = this.get<BackupInfo>(KEY_LAST);
    return l ? `${l.file} (${new Date(l.at).toLocaleString('en-AU', { timeZone: this.cfg.BACKUP_TIMEZONE, dateStyle: 'medium', timeStyle: 'short' })})` : 'none yet';
  }

  private get<T>(key: string): T | undefined {
    const r = this.repo.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? JSON.parse(r.value) as T : undefined;
  }
  private set(key: string, v: unknown) {
    this.repo.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(v));
  }
}
