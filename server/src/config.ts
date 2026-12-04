import { z } from 'zod';

const num = (def: number, min: number, max: number) => z.coerce.number().min(min).max(max).default(def);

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
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const r = schema.safeParse(env);
  if (!r.success) {
    const msg = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid configuration:\n${msg}`);
  }
  return r.data;
}
