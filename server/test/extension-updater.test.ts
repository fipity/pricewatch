import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { buildApp } from '../src/api.ts';
import { Scheduler } from '../src/scheduler.ts';
import { Alerter } from '../src/alerts.ts';
import { ok, silentLog, testConfig, testRepo } from './helpers.ts';

// The real pack tool, a real server, and the real updater and installer scripts
// run with sh against it. systemctl is a stub that records what it was asked.
const ROOT = `${import.meta.dirname}/../..`;
const work = mkdtempSync(join(tmpdir(), 'pw-updater-'));
const pack = join(work, 'pack');
let base: string;
let app: ReturnType<typeof buildApp>;

/** A fake built extension with this build id, packed into `pack`. */
function build(id: string, extra = 'x') {
  const dist = join(work, `dist-${id}`);
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'pricewatch', version: '0.2.0' }));
  writeFileSync(join(dist, 'build.json'), JSON.stringify({ build: id, version: '0.2.0', builtAt: '2026-12-05T00:00:00.000Z' }));
  writeFileSync(join(dist, `file-${extra}.js`), `// ${id}`);
  execFileSync('node', [`${ROOT}/tools/pack-extension.mjs`, dist, pack]);
}

const home = join(work, 'home');
const extDir = join(home, 'pricewatch-extension');
const env = () => ({ ...process.env, HOME: home, PRICEWATCH_SERVER: base, PRICEWATCH_EXTENSION_DIR: extDir, PATH: `${join(work, 'bin')}:${process.env.PATH}` });
/** Run a script without blocking the event loop (the test server answers its curl). */
function sh(args: string[], e: NodeJS.ProcessEnv): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((res) => {
    const p = spawn('sh', args, { env: e });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    p.on('close', (status) => res({ status, stdout, stderr }));
  });
}
const update = () => sh([join(pack, 'pricewatch-extension-update')], env());
const onDisk = () => JSON.parse(readFileSync(join(extDir, 'build.json'), 'utf8')).build;

beforeAll(async () => {
  mkdirSync(join(work, 'bin'), { recursive: true });
  writeFileSync(join(work, 'bin', 'systemctl'), `#!/bin/sh\necho "$@" >> "${join(work, 'systemctl.log')}"\n`);
  chmodSync(join(work, 'bin', 'systemctl'), 0o755);
  const repo = testRepo();
  const cfg = testConfig({ EXTENSION_DIR: pack });
  const alerter = new Alerter(repo, cfg, async () => {}, silentLog);
  const scheduler = new Scheduler(repo, cfg, async () => ok({}), silentLog);
  app = buildApp({ cfg, repo, scheduler: () => scheduler, alerter: () => alerter });
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});
afterAll(() => app?.close());

describe('extension updates', () => {
  test('not built on this server: 404, open without the API key', async () => {
    expect((await fetch(`${base}/extension/build.json`)).status).toBe(404);
  });

  test('pack: tarball, build.json with its sha256, the scripts', async () => {
    build('b1');
    const b = await (await fetch(`${base}/extension/build.json`)).json();
    expect(b).toMatchObject({ build: 'b1', version: '0.2.0', sha256: expect.stringMatching(/^[0-9a-f]{64}$/), size: expect.any(Number) });
    const tgz = await fetch(`${base}/extension/pricewatch-extension.tar.gz`);
    expect(tgz.headers.get('content-type')).toBe('application/gzip');
    expect((await tgz.arrayBuffer()).byteLength).toBe(b.size);
  });

  test('updater: installs, then "up to date", then swaps in a new build (old files gone)', async () => {
    build('b1', 'one');
    const first = await update();
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(/^Updated to 0\.2\.0 \(b1\)/);
    expect(first.stderr).toBe(''); // a first install has no build.json yet: no complaint
    expect(onDisk()).toBe('b1');
    expect(existsSync(join(extDir, 'file-one.js'))).toBe(true);
    expect((await update()).stdout).toBe('Up to date: 0.2.0 (b1)\n');
    build('b2', 'two');
    const r = await update();
    expect(r.stdout).toMatch(/Updated to 0\.2\.0 \(b2\).*\(was b1\)/);
    expect(onDisk()).toBe('b2');
    expect(existsSync(join(extDir, 'file-one.js'))).toBe(false);
    expect(existsSync(join(extDir, 'file-two.js'))).toBe(true);
    // Nothing left behind next to the folder.
    expect(execFileSync('ls', ['-A', home], { encoding: 'utf8' }).trim()).toBe('pricewatch-extension');
  });

  test('updater: a download that doesn\'t match its sha256 is refused and nothing changes', async () => {
    build('b3', 'three');
    const bj = join(pack, 'build.json');
    const b = JSON.parse(readFileSync(bj, 'utf8'));
    writeFileSync(bj, JSON.stringify({ ...b, sha256: '0'.repeat(64) }));
    const r = await update();
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("didn't match its sha256");
    expect(onDisk()).toBe('b2');
  });

  test('updater: server unreachable says so', async () => {
    const r = await sh([join(pack, 'pricewatch-extension-update')], { ...env(), PRICEWATCH_SERVER: 'http://127.0.0.1:9' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("Can't reach http://127.0.0.1:9");
  });

  test('installer: fills in the server, installs the updater and a user timer, runs it once', async () => {
    build('b4', 'four');
    const script = await (await fetch(`${base}/extension/install.sh`)).text();
    expect(script).toContain(`SERVER=\${1:-${base}}`);
    expect(script).toContain('s#@SERVER@#$SERVER#'); // the updater's own placeholder is left for the installer's sed
    writeFileSync(join(work, 'install.sh'), script);
    const r = await sh([join(work, 'install.sh')], { ...env(), PRICEWATCH_SERVER: '', PRICEWATCH_EXTENSION_DIR: '' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('Updated to 0.2.0 (b4)');
    expect(r.stdout).toContain('Automatic updates are on');
    const bin = readFileSync(join(home, '.local/bin/pricewatch-extension-update'), 'utf8');
    expect(bin).toContain(`SERVER=\${PRICEWATCH_SERVER:-${base}}`);
    expect(bin).toContain(`DIR=\${PRICEWATCH_EXTENSION_DIR:-${extDir}}`);
    expect(readFileSync(join(home, '.config/systemd/user/pricewatch-extension-update.timer'), 'utf8')).toMatch(/OnUnitActiveSec=15min/);
    expect(readFileSync(join(work, 'systemctl.log'), 'utf8')).toBe('--user daemon-reload\n--user enable --now pricewatch-extension-update.timer\n');
    expect(onDisk()).toBe('b4');
  });

  test('installer: PUBLIC_URL wins over the address it was fetched from', async () => {
    const repo = testRepo();
    const cfg = testConfig({ EXTENSION_DIR: pack, PUBLIC_URL: 'https://pricewatch.example.ts.net/' });
    const a = buildApp({ cfg, repo, scheduler: () => new Scheduler(repo, cfg, async () => ok({}), silentLog), alerter: () => new Alerter(repo, cfg, async () => {}, silentLog) });
    const r = await a.inject('/extension/install.sh');
    expect(r.body).toContain('SERVER=${1:-https://pricewatch.example.ts.net}');
  });
});
