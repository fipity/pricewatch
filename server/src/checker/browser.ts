import { chromium, type Browser, type BrowserContext } from 'playwright';

/** A plain, honest desktop profile: real Chrome UA, en-AU, Sydney time. No stealth tricks. */
export const PROFILE = {
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36',
  locale: 'en-AU',
  timezoneId: 'Australia/Sydney',
  viewport: { width: 1366, height: 768 },
  extraHTTPHeaders: { 'Accept-Language': 'en-AU,en;q=0.9' },
};

export type ContextHook = (ctx: BrowserContext) => Promise<void>;

/**
 * Launches Chromium on demand and closes it after a quiet minute, so the server
 * holds no browser memory between check batches.
 */
export class BrowserPool {
  private browser?: Promise<Browser>;
  private active = 0;
  private idleTimer?: NodeJS.Timeout;

  /** For the watchdog: the last failed launch, and the last time the browser was there when needed. */
  lastError: { at: string; message: string } | null = null;
  lastOkAt: string | null = null;

  private readonly idleMs: number;
  private readonly hook?: ContextHook;

  constructor(idleMs = 60_000, hook?: ContextHook) {
    this.idleMs = idleMs;
    this.hook = hook;
  }

  async withContext<T>(fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
    clearTimeout(this.idleTimer);
    this.active++;
    let ctx: BrowserContext | undefined;
    try {
      this.browser ??= chromium.launch({ args: ['--disable-dev-shm-usage'] });
      const browser = await this.browser.catch((e) => {
        this.browser = undefined;
        this.lastError = { at: new Date().toISOString(), message: (e as Error).message.split('\n')[0]! };
        throw e;
      });
      this.lastOkAt = new Date().toISOString();
      ctx = await browser.newContext(PROFILE);
      // Save bandwidth (and be polite): no images, fonts or video.
      await ctx.route('**/*', (r) => (['image', 'font', 'media'].includes(r.request().resourceType()) ? r.abort() : r.fallback()));
      if (this.hook) await this.hook(ctx);
      return await fn(ctx);
    } finally {
      await ctx?.close().catch(() => {});
      if (--this.active === 0) this.idleTimer = setTimeout(() => void this.close(), this.idleMs);
    }
  }

  async close() {
    clearTimeout(this.idleTimer);
    const b = this.browser;
    this.browser = undefined;
    if (b) await (await b.catch(() => undefined))?.close().catch(() => {});
  }

  get running() { return !!this.browser; }
  health() { return { lastError: this.lastError, lastOkAt: this.lastOkAt }; }
}
