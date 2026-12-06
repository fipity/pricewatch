import { z } from 'zod';

const num = (def: number, min: number, max: number) => z.coerce.number().min(min).max(max).default(def);
const timeZone = z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true; } catch { return false; } }, 'unknown time zone');

const schema = z.object({
  API_KEY: z.string().min(16, 'API_KEY must be at least 16 characters (try: openssl rand -hex 24)'),
  PORT: num(8096, 1, 65535),
  HOST: z.string().default('0.0.0.0'),
  DB_PATH: z.string().default('/data/pricewatch.db'),
  CHECK_INTERVAL_HOURS: num(6, 0.25, 168),
  CHECK_JITTER_MINUTES: num(30, 0, 720),
  DOMAIN_GAP_SECONDS: num(60, 5, 3600),
  CHECK_CONCURRENCY: num(1, 1, 2),
  DEFAULT_DROP_THRESHOLD: num(10, 1, 90),
  RETRY_DELAYS_SECONDS: z.string().default('30,120').transform((s) => s.split(',').map(Number).filter((n) => n > 0)),
  BROKEN_AFTER_FAILURES: num(3, 1, 20),
  NAV_TIMEOUT_SECONDS: num(45, 5, 180),
  NTFY_URL: z.string().url().default('http://ntfy'),
  NTFY_TOPIC: z.string().default('pricewatch'),
  SCHEDULER: z.enum(['on', 'off']).default('on'),
  DEBUG: z.enum(['0', '1']).default('0'),
  /** The built web dashboard (web/dist), served at /. Missing directory = no dashboard. */
  WEB_DIR: z.string().default(new URL('../../web/dist', import.meta.url).pathname),
  /**
   * The dashboard's address as your phone reaches it (e.g. the Tailscale https
   * one). Optional: alerts that open the dashboard (a finished find) get a tap
   * link only when it's set.
   */
  PUBLIC_URL: z.preprocess((v) => (v === '' ? undefined : v), z.string().url().refine((u) => /^https?:\/\//i.test(u), 'http(s) URL only').optional()),
  /** Nightly backups: where (./backups on the host), how many automatic copies to keep (0 = off), when, in which time zone. */
  BACKUP_DIR: z.string().default('/backups'),
  BACKUP_KEEP: num(14, 0, 365),
  BACKUP_TIME: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour').default('03:30'),
  /** Optional; defaults to TIMEZONE. */
  BACKUP_TIMEZONE: z.preprocess((v) => (v === '' ? undefined : v), timeZone.optional()),
  /** Your local time zone: night-time jobs (backups, automatic searches) follow it. */
  TIMEZONE: timeZone.default('Australia/Sydney'),
  /**
   * Search each product again at the stores it isn't at, every this many days
   * (0 = never). One automatic search a night, between 01:00 and 05:00 local.
   */
  FIND_EVERY_DAYS: num(30, 0, 365),
  /**
   * The sale calendar (sales.ts): faster checks during sales, sale names in
   * alerts, the sale-start alert. The rate is a dashboard setting; off here
   * means no sales at all (tests run with it off so the date doesn't matter).
   */
  SALES: z.enum(['on', 'off']).default('on'),
  /** The weekly summary alert: on or off, which day and when (local, TIMEZONE). */
  SUMMARY: z.enum(['on', 'off']).default('on'),
  SUMMARY_DAY: z.preprocess((v) => (typeof v === 'string' ? v.trim().toLowerCase().slice(0, 3) : v), z.enum(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])).default('sun'),
  SUMMARY_TIME: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM, 24-hour').default('18:00'),
  /** The packed extension for the laptop updater (tools/pack-extension.mjs), served at /extension/. Missing = not offered. */
  EXTENSION_DIR: z.string().default(new URL('../../extension/pack', import.meta.url).pathname),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Config = Omit<z.infer<typeof schema>, 'BACKUP_TIMEZONE'> & { BACKUP_TIMEZONE: string };

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  return { ...r.data, BACKUP_TIMEZONE: r.data.BACKUP_TIMEZONE ?? r.data.TIMEZONE };
}
