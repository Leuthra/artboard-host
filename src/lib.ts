export type Env = {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: Fetcher;
  ADMIN_HOST: string;
  PUBLIC_ORIGIN: string;
  BRAND_NAME: string;
  BRAND_COLOR: string;
  BRAND_LOGO_URL: string;
  BRAND_HOME_URL: string;
  UI_LANG?: string;
  TIMEZONE?: string;
  ADMIN_PASSWORD: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  NOTIFY_WEBHOOK_URL?: string;
  CONVERTER_URL?: string;
  SESSION_SECRET: string;
};

export type Project = {
  id: string;
  slug: string;
  title: string;
  client: string;
  password_hash: string | null;
  current_version_id: string | null;
  entry_file: string | null;
  last_version_n: number;
  show_notes: number;
  links_only: number;
  allow_comments: number;
  allow_download: number;
  watermark: string;
  palette: string;
  og_at: number | null;
  created_at: number;
  updated_at: number;
};

export type Version = {
  id: string;
  project_id: string;
  n: number;
  status: 'uploading' | 'ready';
  note: string;
  file_count: number;
  total_bytes: number;
  manifest: string | null;
  created_at: number;
};

export type Slide = { title: string; notes?: string };

/**
 * What an upload contains.
 *   prototype: HTML screens grouped in tabs (tabs, screens, entry)
 *   deck:      one HTML presentation with slides (file, w, h, slides)
 *   pdf:       one PDF document (file)
 */
export type Manifest = {
  kind?: 'prototype' | 'deck' | 'pdf'; // missing = prototype
  source: 'canvas' | 'readme' | 'html' | 'deck' | 'pdf';
  tabs: { id: string; name: string }[];
  screens: { file: string; title: string; tab: string; w: number; h: number }[];
  entry: string | null;
  file?: string;
  w?: number;
  h?: number;
  slides?: Slide[];
};

const enc = new TextEncoder();

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** JSON that is safe to place inside a <script> tag. */
export const jsonForScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

export const now = () => Math.floor(Date.now() / 1000);

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 20);

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function slugify(s: string) {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

const b64url = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromB64url = (s: string) => {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function hmacKey(secret: string) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function sign(secret: string, data: string) {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data));
  return b64url(sig);
}

export async function verify(secret: string, data: string, sig: string) {
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(sig), enc.encode(data));
  } catch {
    return false;
  }
}

function constantTimeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Compares two secrets without leaking their content or length (both are HMAC'd first). */
export async function safeEqual(secret: string, a: string, b: string) {
  const [x, y] = await Promise.all([sign(secret, a), sign(secret, b)]);
  return constantTimeEqual(x, y);
}

const PBKDF2_ITER = 100_000;

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITER }, key, 256);
  return `pbkdf2$${PBKDF2_ITER}$${b64url(salt)}$${b64url(bits)}`;
}

export async function checkPassword(password: string, stored: string) {
  const [scheme, iter, salt, hash] = stored.split('$');
  if (scheme !== 'pbkdf2') return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromB64url(salt), iterations: Number(iter) },
    key,
    256,
  );
  return constantTimeEqual(b64url(bits), hash);
}

export function cookieAttrs(url: URL, path = '/', maxAge?: number, sameSite: 'Lax' | 'Strict' = 'Lax') {
  const parts = [`Path=${path}`, 'HttpOnly', `SameSite=${sameSite}`];
  if (url.protocol === 'https:') parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

const MIME: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  wasm: 'application/wasm',
};

export const mimeFor = (path: string) => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';

/** Normalise an uploaded path; returns null for anything that tries to escape the version folder. */
export function cleanPath(p: string) {
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..' || s.startsWith('.'))) return null;
  const out = parts.join('/');
  return out && out.length <= 512 ? out : null;
}

export const fileKey = (projectId: string, versionId: string, path: string) => `${projectId}/${versionId}/${path}`;

export async function deletePrefix(bucket: R2Bucket, prefix: string) {
  let cursor: string | undefined;
  do {
    const list = await bucket.list({ prefix, cursor, limit: 1000 });
    if (list.objects.length) await bucket.delete(list.objects.map((o) => o.key));
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
}

/**
 * Refuses to run with an example or short SESSION_SECRET: anyone who knows it could forge admin cookies.
 * Returns a message for the operator, or null when the configuration is fine.
 */
export function configProblem(env: Env) {
  const secret = env.SESSION_SECRET ?? '';
  if (secret.length < 32 || /change-me/i.test(secret)) return 'SESSION_SECRET is missing, too short or still the example value. Set a random string of at least 32 characters.';
  if (!env.ADMIN_PASSWORD) return 'ADMIN_PASSWORD is not set.';
  return null;
}

export type SluggedManifest = Omit<Manifest, 'tabs' | 'screens'> & {
  tabs: (Manifest['tabs'][number] & { slug: string })[];
  screens: (Manifest['screens'][number] & { slug: string })[];
};

/** Words that cannot be tab slugs because they are routes under /p/<project>/. */
const RESERVED_SLUGS = ['v', 'unlock'];

/**
 * Gives every tab and screen a readable, unique slug for URLs like /p/<project>/<tab>/<screen>.
 * Screens whose tab is unknown (artboards without a canvas page) are placed in the first tab.
 */
export function withSlugs(m: Manifest): SluggedManifest {
  const unique = (base: string, used: Set<string>) => {
    let s = base;
    for (let i = 2; used.has(s); i++) s = `${base}-${i}`;
    used.add(s);
    return s;
  };
  const known = new Set(m.tabs.map((t) => t.id));
  const firstTab = m.tabs[0]?.id;
  const tabUsed = new Set(RESERVED_SLUGS);
  const tabs = m.tabs.map((t) => ({ ...t, slug: unique(slugify(t.name) || 'tab', tabUsed) }));
  const tabSlug = new Map(tabs.map((t) => [t.id, t.slug]));
  const screenUsed = new Map<string, Set<string>>();
  const screens = m.screens.map((sc) => {
    const tab = known.has(sc.tab) || !firstTab ? sc.tab : firstTab;
    const ts = tabSlug.get(tab) ?? '';
    let base = slugify(sc.title) || slugify(sc.file.replace(/(\.dc)?\.html?$/i, '')) || 'screen';
    // "Phone" tab + "Phone home" screen → /phone/home
    if (ts && base.startsWith(`${ts}-`)) base = base.slice(ts.length + 1);
    if (!screenUsed.has(tab)) screenUsed.set(tab, new Set());
    return { ...sc, tab, slug: unique(base, screenUsed.get(tab)!) };
  });
  return { ...m, tabs, screens };
}

/** Unguessable token for share links (about 120 bits). */
export function randomToken() {
  return b64url(crypto.getRandomValues(new Uint8Array(15)));
}

/** "Desktop · Chrome", "Phone · Safari", … from a User-Agent header. Nothing more specific is kept. */
export function deviceOf(ua: string) {
  const type = /iPad|Tablet/i.test(ua) ? 'Tablet' : /Mobi|iPhone|Android/i.test(ua) ? 'Phone' : 'Desktop';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Firefox\//.test(ua)
        ? 'Firefox'
        : /Chrome\//.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'Other';
  return `${type} · ${browser}`;
}

export type Swatch = { name: string; hex: string };

/** Parses "Primary #E8590C" lines (or a stored JSON list) into swatches. */
export function parsePalette(input: string): Swatch[] {
  try {
    const list = JSON.parse(input);
    if (Array.isArray(list)) return list.filter((s) => s && /^#[0-9a-f]{3,8}$/i.test(s.hex)).slice(0, 60);
  } catch {}
  return input
    .split('\n')
    .map((line) => {
      const m = line.match(/^(.*?)\s*(#[0-9a-f]{3}(?:[0-9a-f]{3})?(?:[0-9a-f]{2})?)\s*$/i);
      return m ? { name: m[1].trim().slice(0, 60), hex: m[2].toUpperCase() } : null;
    })
    .filter((s): s is Swatch => !!s)
    .slice(0, 60);
}

export const validEmail = (s: string) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(s);
