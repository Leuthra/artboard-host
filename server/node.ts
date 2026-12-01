/**
 * Runs the Worker on plain Node.js (for Docker/Podman or any VPS) instead of Cloudflare.
 *
 * The Cloudflare bindings are replaced by small local implementations:
 *   DB     → SQLite file (node:sqlite, built into Node 24)
 *   FILES  → files on disk
 *   ASSETS → the public/ folder
 *
 * Configuration comes from environment variables with the same names as in wrangler.jsonc,
 * plus DATA_DIR (default ./data), PORT (default 8080) and HOST (default 0.0.0.0).
 */
import { serve } from '@hono/node-server';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index';
import { mimeFor } from '../src/lib';

const ROOT = resolve(process.env.APP_DIR ?? process.cwd());
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(ROOT, 'data'));
const FILES_DIR = join(DATA_DIR, 'files');
const PUBLIC_DIR = join(ROOT, 'public');
mkdirSync(FILES_DIR, { recursive: true });

// ---------- DB: a D1-compatible wrapper around SQLite ----------

const sqlite = new DatabaseSync(join(DATA_DIR, 'app.db'));
sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

const clean = (params: unknown[]) => params.map((p) => (p === undefined ? null : p)) as any[];

class Statement {
  constructor(
    private sql: string,
    private params: unknown[] = [],
  ) {}
  bind(...params: unknown[]) {
    return new Statement(this.sql, params);
  }
  async first<T>() {
    return (sqlite.prepare(this.sql).get(...clean(this.params)) as T | undefined) ?? null;
  }
  async all<T>() {
    return { results: sqlite.prepare(this.sql).all(...clean(this.params)) as T[], success: true };
  }
  async run() {
    return { success: true, meta: sqlite.prepare(this.sql).run(...clean(this.params)) };
  }
  runSync() {
    return sqlite.prepare(this.sql).run(...clean(this.params));
  }
}

const DB = {
  prepare: (sql: string) => new Statement(sql),
  async batch(statements: Statement[]) {
    sqlite.exec('BEGIN');
    try {
      const out = statements.map((s) => ({ success: true, meta: s.runSync() }));
      sqlite.exec('COMMIT');
      return out;
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  },
};

/** Applies migrations/*.sql that have not run yet, in name order. */
function migrate() {
  sqlite.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)');
  const dir = join(ROOT, 'migrations');
  const done = new Set((sqlite.prepare('SELECT name FROM _migrations').all() as { name: string }[]).map((r) => r.name));
  for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    sqlite.exec('BEGIN');
    try {
      sqlite.exec(readFileSync(join(dir, name), 'utf8'));
      sqlite.prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)').run(name, Date.now());
      sqlite.exec('COMMIT');
      console.log(`migration applied: ${name}`);
    } catch (err) {
      sqlite.exec('ROLLBACK');
      throw err;
    }
  }
}

// ---------- FILES: an R2-compatible store on disk ----------

function filePath(key: string) {
  const full = resolve(FILES_DIR, key);
  if (!full.startsWith(FILES_DIR + sep)) throw new Error('bad key');
  return full;
}

// The content type given on put is kept next to the file ("<name>.__type"), like R2's httpMetadata.
const TYPE_SUFFIX = '.__type';

const FILES = {
  async put(key: string, body: ReadableStream | ArrayBuffer | string, opts: { httpMetadata?: { contentType?: string } } = {}) {
    const full = filePath(key);
    await mkdir(dirname(full), { recursive: true });
    const data = body instanceof ReadableStream ? Readable.fromWeb(body as any) : typeof body === 'string' ? body : Buffer.from(body);
    await writeFile(full, data);
    const type = opts.httpMetadata?.contentType;
    if (type && type !== mimeFor(key)) await writeFile(full + TYPE_SUFFIX, type);
    else await rm(full + TYPE_SUFFIX, { force: true });
  },
  async get(key: string, opts: { onlyIf?: Headers } = {}) {
    const full = filePath(key);
    const info = await stat(full).catch(() => null);
    if (!info?.isFile()) return null;
    const type = await readFile(full + TYPE_SUFFIX, 'utf8').catch(() => mimeFor(key));
    const httpEtag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const meta = {
      key,
      size: info.size,
      httpEtag,
      writeHttpMetadata(headers: Headers) {
        headers.set('Content-Type', type);
      },
    };
    if (opts.onlyIf?.get('If-None-Match') === httpEtag) return meta; // no body: precondition failed, like R2
    return { ...meta, body: Readable.toWeb(createReadStream(full)) };
  },
  async list({ prefix = '' }: { prefix?: string } = {}) {
    const base = filePath(prefix.replace(/\/$/, '') || '.');
    const objects: { key: string; size: number }[] = [];
    const walk = (dir: string) => {
      if (!existsSync(dir)) return;
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (!entry.name.endsWith(TYPE_SUFFIX)) objects.push({ key: full.slice(FILES_DIR.length + 1).split(sep).join('/'), size: statSync(full).size });
      }
    };
    if (existsSync(base) && statSync(base).isDirectory()) walk(base);
    return { objects: objects.filter((o) => o.key.startsWith(prefix)), truncated: false, cursor: undefined };
  },
  async delete(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      await rm(filePath(key), { force: true });
      await rm(filePath(key) + TYPE_SUFFIX, { force: true });
      // Prune folders that became empty.
      for (let dir = dirname(filePath(key)); dir.startsWith(FILES_DIR + sep); dir = dirname(dir)) {
        if ((await readdir(dir).catch(() => ['x'])).length) break;
        await rmdir(dir).catch(() => {});
      }
    }
  },
};

// ---------- ASSETS: the public/ folder ----------

const ASSETS = {
  async fetch(request: Request) {
    const path = decodeURIComponent(new URL(request.url).pathname);
    const full = resolve(PUBLIC_DIR, `.${path}`);
    if (!full.startsWith(PUBLIC_DIR + sep) || !existsSync(full) || !statSync(full).isFile()) return new Response('Not found', { status: 404 });
    return new Response(Readable.toWeb(createReadStream(full)) as any, {
      headers: { 'Content-Type': mimeFor(full), 'Cache-Control': 'public, max-age=3600' },
    });
  },
};

// ---------- server ----------

const keys = [
  'ADMIN_HOST', 'PUBLIC_ORIGIN', 'BRAND_NAME', 'BRAND_COLOR', 'BRAND_LOGO_URL', 'BRAND_HOME_URL', 'UI_LANG', 'TIMEZONE',
  'ADMIN_PASSWORD', 'SESSION_SECRET', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'NOTIFY_WEBHOOK_URL', 'CONVERTER_URL',
];
const env: Record<string, unknown> = Object.fromEntries(keys.map((k) => [k, process.env[k] ?? '']));
env.BRAND_NAME ||= 'Artboard Host';
env.BRAND_COLOR ||= '#0D99FF';
Object.assign(env, { DB, FILES, ASSETS });

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} };
// Only trust X-Forwarded-* when a reverse proxy in front of this server sets them.
const trustProxy = process.env.TRUST_PROXY !== 'false';

migrate();

serve(
  {
    port: Number(process.env.PORT ?? 8080),
    hostname: process.env.HOST ?? '0.0.0.0',
    fetch(request) {
      if (trustProxy) {
        const url = new URL(request.url);
        const proto = request.headers.get('X-Forwarded-Proto');
        const host = request.headers.get('X-Forwarded-Host');
        if (proto === 'https' || host) {
          if (proto === 'https') url.protocol = 'https:';
          if (host) url.host = host;
          const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
          request = new Request(url, { method: request.method, headers: request.headers, body: hasBody ? request.body : undefined, duplex: 'half' } as RequestInit);
        }
      }
      return worker.fetch(request as any, env as any, ctx as any);
    },
  },
  (info) => console.log(`artboard-host listening on ${info.address}:${info.port} · data in ${DATA_DIR}`),
);
