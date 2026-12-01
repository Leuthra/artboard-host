import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { clientStrings, langOf, translator } from './i18n';
import {
  type Env,
  type Manifest,
  type Project,
  type SluggedManifest,
  type Version,
  checkPassword,
  cleanPath,
  cookieAttrs,
  deviceOf,
  esc,
  fileKey,
  jsonForScript,
  newId,
  now,
  parsePalette,
  sign,
  slugify,
  validEmail,
  verify,
  withSlugs,
} from './lib';
import { adminUrl, notify } from './notify';

type Ctx = Context<{ Bindings: Env }>;
export const publicApp = new Hono<{ Bindings: Env }>();

const GATE_COOKIE = 'g'; // password unlocked (path /p/<slug>)
const LINK_COOKIE = 'lk'; // opened through a share link (path /p/<slug>)
const EMAIL_COOKIE = 'em'; // email given at an email gate (path /p/<slug>)
const VISITOR_COOKIE = 'vid'; // random visitor id for analytics (path /)
const DAY = 86400;
const GATE_TTL = 30 * DAY;
/** Export files that are only useful to the design tool, never served to clients. */
const HIDDEN_FILES = /(^|\/)canvas\.json$|\.md$/i;

const b64 = (s: string) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
const t = (env: Env) => translator(langOf(env));

// ---------- signed cookies and tokens ----------

async function signedValue(env: Env, data: string, payload: string, ttl: number) {
  const exp = String(now() + ttl);
  return `${payload}.${exp}.${await sign(env.SESSION_SECRET, `${data}:${payload}:${exp}`)}`;
}

async function readSigned(env: Env, data: string, value: string | undefined) {
  const [payload, exp, sig] = (value ?? '').split('.');
  if (!payload || !exp || !sig || Number(exp) < now()) return null;
  return (await verify(env.SESSION_SECRET, `${data}:${payload}:${exp}`, sig)) ? payload : null;
}

// The password cookie's signature covers the password hash, so changing the password signs everyone out.
const gateData = (p: Project) => `gate:${p.id}:${p.password_hash}`;
const portalData = (slug: string, hash: string | null) => `portal:${slug}:${hash}`;

/** Short-lived token that lets the presenter view open a deck without the client's password. */
export async function presenterToken(env: Env, projectId: string) {
  return signedValue(env, 'present', projectId, 12 * 3600);
}

// ---------- data access ----------

type LinkRow = { id: string; project_id: string; token: string; label: string; require_email: number; expires_at: number | null; revoked: number };
type PortalRow = { slug: string; client: string; password_hash: string | null; enabled: number };

async function findProject(env: Env, slug: string | undefined) {
  return env.DB.prepare('SELECT * FROM projects WHERE slug = ?').bind(slug ?? '').first<Project>();
}

async function findVersion(env: Env, p: Project, n?: string) {
  if (n && /^\d+$/.test(n)) {
    return env.DB.prepare("SELECT * FROM versions WHERE project_id = ? AND n = ? AND status = 'ready'").bind(p.id, Number(n)).first<Version>();
  }
  if (!p.current_version_id) return null;
  return env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(p.current_version_id).first<Version>();
}

const linkUsable = (l: LinkRow | null) => !!l && !l.revoked && (l.expires_at === null || l.expires_at > now());

// ---------- access rules ----------

type Access =
  | { ok: true; via: 'open' | 'password' | 'link' | 'portal' | 'presenter'; link: LinkRow | null; email: string | null }
  | { ok: false; reason: 'password' | 'link' | 'expired' | 'email'; link?: LinkRow };

/**
 * Who may open a project:
 *   presenter token → yes;  unlocked client portal (with a password) → yes;
 *   otherwise: share link (required when links_only), then the project password, then the link's email gate.
 */
async function access(c: Ctx, p: Project): Promise<Access> {
  const env = c.env;
  const pt = c.req.query('pt');
  if (pt && (await readSigned(env, 'present', pt)) === p.id) return { ok: true, via: 'presenter', link: null, email: null };

  if (p.client) {
    const slug = slugify(p.client);
    const portal = await env.DB.prepare('SELECT * FROM portals WHERE slug = ? AND enabled = 1').bind(slug).first<PortalRow>();
    if (portal?.password_hash && (await readSigned(env, portalData(slug, portal.password_hash), getCookie(c, `pt_${slug}`)))) {
      return { ok: true, via: 'portal', link: null, email: null };
    }
  }

  let link: LinkRow | null = null;
  const linkId = await readSigned(env, `link:${p.id}`, getCookie(c, LINK_COOKIE));
  if (linkId) {
    link = await env.DB.prepare('SELECT * FROM share_links WHERE id = ? AND project_id = ?').bind(linkId, p.id).first<LinkRow>();
    if (!linkUsable(link)) return { ok: false, reason: 'expired' };
  }
  if (p.links_only && !link) return { ok: false, reason: 'link' };
  if (p.password_hash && !(await readSigned(env, gateData(p), getCookie(c, GATE_COOKIE)))) return { ok: false, reason: 'password' };

  const emailRaw = await readSigned(env, `email:${p.id}`, getCookie(c, EMAIL_COOKIE));
  const email = emailRaw ? unb64(emailRaw) : null;
  if (link?.require_email && !email) return { ok: false, reason: 'email', link };
  return { ok: true, via: link ? 'link' : p.password_hash ? 'password' : 'open', link, email };
}

/** Page shown when access is refused. */
function refused(c: Ctx, p: Project, a: Extract<Access, { ok: false }>) {
  const tr = t(c.env);
  if (a.reason === 'password') return c.html(gatePage(c.env, p, false), 401);
  if (a.reason === 'email') return c.html(emailPage(c.env, p, false), 401);
  return c.html(messagePage(c.env, tr(a.reason === 'expired' ? 'linkExpired' : 'linkRequired'), ogHead(c.env, p)), 403);
}

/** Only same-origin pages may post comments, approvals and analytics (no cross-site spam). */
function sameOrigin(req: Request) {
  const site = req.headers.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin';
  const origin = req.headers.get('Origin');
  try {
    return !!origin && new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

const safeBack = (root: string, back: string) => ((back === root || back.startsWith(`${root}/`) || back.startsWith(`${root}?`)) && !back.includes('//') ? back : root);

// ---------- routes: entry points ----------

publicApp.get('/', (c) => (c.env.BRAND_HOME_URL ? c.redirect(c.env.BRAND_HOME_URL, 302) : c.html(messagePage(c.env, t(c.env)('nothingHere')), 404)));

// Share link: remember which link was used, then open the project.
publicApp.get('/s/:token', async (c) => {
  const link = await c.env.DB.prepare('SELECT * FROM share_links WHERE token = ?').bind(c.req.param('token')).first<LinkRow>();
  if (!link) return c.html(messagePage(c.env, t(c.env)('notFound')), 404);
  const p = await c.env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(link.project_id).first<Project>();
  if (!p) return c.html(messagePage(c.env, t(c.env)('notFound')), 404);
  if (!linkUsable(link)) return c.html(messagePage(c.env, t(c.env)('linkExpired'), ogHead(c.env, p)), 410);
  const url = new URL(c.req.url);
  const ttl = link.expires_at ? Math.max(60, link.expires_at - now()) : 365 * DAY;
  c.header('Set-Cookie', `${LINK_COOKIE}=${await signedValue(c.env, `link:${p.id}`, link.id, ttl)}; ${cookieAttrs(url, `/p/${p.slug}`, ttl)}`);
  return c.html(redirectPage(c.env, p, `/p/${p.slug}`));
});

publicApp.post('/p/:slug/unlock', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.notFound();
  const form = await c.req.formData();
  if (!p.password_hash || !(await checkPassword(String(form.get('password') ?? ''), p.password_hash))) {
    await new Promise((r) => setTimeout(r, 600));
    return c.html(gatePage(c.env, p, true), 401);
  }
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${GATE_COOKIE}=${await signedValue(c.env, gateData(p), '1', GATE_TTL)}; ${cookieAttrs(url, `/p/${p.slug}`, GATE_TTL)}`);
  return c.redirect(safeBack(`/p/${p.slug}`, String(form.get('back') ?? '')), 303);
});

publicApp.post('/p/:slug/email', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.notFound();
  const form = await c.req.formData();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  if (!validEmail(email)) return c.html(emailPage(c.env, p, true), 400);
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${EMAIL_COOKIE}=${await signedValue(c.env, `email:${p.id}`, b64(email), 365 * DAY)}; ${cookieAttrs(url, `/p/${p.slug}`, 365 * DAY)}`);
  return c.redirect(safeBack(`/p/${p.slug}`, String(form.get('back') ?? '')), 303);
});

// Link preview image (no secrets in it, so it is public even for protected projects).
publicApp.get('/og/:file', async (c) => {
  const slug = c.req.param('file').replace(/\.png$/, '');
  const p = await findProject(c.env, slug);
  const obj = p ? await c.env.FILES.get(`${p.id}/_og`) : null;
  if (!obj || !('body' in obj)) return c.text('Not found', 404);
  const headers = new Headers({ 'Cache-Control': 'public, max-age=3600' });
  obj.writeHttpMetadata(headers);
  return new Response(obj.body, { headers });
});

// ---------- routes: client portal ----------

publicApp.get('/c/:slug', async (c) => {
  const slug = c.req.param('slug');
  const portal = await c.env.DB.prepare('SELECT * FROM portals WHERE slug = ? AND enabled = 1').bind(slug).first<PortalRow>();
  if (!portal) return c.html(messagePage(c.env, t(c.env)('notFound')), 404);
  if (portal.password_hash && !(await readSigned(c.env, portalData(slug, portal.password_hash), getCookie(c, `pt_${slug}`)))) {
    return c.html(portalGatePage(c.env, portal, false), 401);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, v.manifest AS manifest FROM projects p JOIN versions v ON v.id = p.current_version_id ORDER BY p.updated_at DESC`,
  ).all<Project & { manifest: string }>();
  return c.html(portalPage(c.env, portal, results.filter((p) => slugify(p.client) === slug)), 200, { 'Cache-Control': 'no-store' });
});

publicApp.post('/c/:slug/unlock', async (c) => {
  const slug = c.req.param('slug');
  const portal = await c.env.DB.prepare('SELECT * FROM portals WHERE slug = ? AND enabled = 1').bind(slug).first<PortalRow>();
  if (!portal) return c.notFound();
  const form = await c.req.formData();
  if (!portal.password_hash || !(await checkPassword(String(form.get('password') ?? ''), portal.password_hash))) {
    await new Promise((r) => setTimeout(r, 600));
    return c.html(portalGatePage(c.env, portal, true), 401);
  }
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `pt_${slug}=${await signedValue(c.env, portalData(slug, portal.password_hash), '1', GATE_TTL)}; ${cookieAttrs(url, '/', GATE_TTL)}`);
  return c.redirect(`/c/${slug}`, 303);
});

// ---------- routes: analytics ----------

publicApp.post('/p/:slug/_t/start', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.json({ error: 'bad origin' }, 403);
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const a = await access(c, p);
  if (!a.ok || a.via === 'presenter') return c.json({ id: null });
  const body = await c.req.json<{ v?: number }>().catch(() => ({}) as { v?: number });
  const url = new URL(c.req.url);
  let visitor = getCookie(c, VISITOR_COOKIE);
  if (!visitor || !/^[\w-]{10,40}$/.test(visitor)) {
    visitor = newId();
    c.header('Set-Cookie', `${VISITOR_COOKIE}=${visitor}; ${cookieAttrs(url, '/', 365 * DAY)}`);
  }
  const recent = await c.env.DB.prepare('SELECT 1 FROM visits WHERE project_id = ? AND visitor = ? AND last_seen_at > ?').bind(p.id, visitor, now() - 6 * 3600).first();
  const id = newId();
  const device = deviceOf(c.req.header('User-Agent') ?? '');
  const country = (c.req.header('CF-IPCountry') ?? '').slice(0, 2).replace(/[^A-Z]/g, '');
  await c.env.DB.prepare(
    'INSERT INTO visits (id, project_id, version_n, link_id, visitor, email, device, country, started_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, p.id, Math.max(0, Number(body.v) || 0), a.link?.id ?? null, visitor, a.email, device, country, now(), now())
    .run();
  if (!recent) {
    const who = a.email || a.link?.label || t(c.env)('n.someone');
    notify(c.env, (pr) => c.executionCtx.waitUntil(pr), {
      type: 'visit',
      project: { id: p.id, title: p.title, slug: p.slug },
      text: t(c.env)('n.visit', { who, title: p.title, device }),
      url: adminUrl(c.env, p.id),
      data: { email: a.email, link: a.link?.label ?? null, device },
    });
  }
  return c.json({ id });
});

publicApp.post('/p/:slug/_t/ping', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.body(null, 204);
  // sendBeacon posts text/plain; parse it ourselves.
  let body: { id?: string; items?: Record<string, number>; views?: Record<string, number> };
  try {
    body = JSON.parse(await c.req.text());
  } catch {
    return c.body(null, 400);
  }
  const visit = await c.env.DB.prepare('SELECT id, visitor FROM visits WHERE id = ? AND project_id = ?').bind(body.id ?? '', p.id).first<{ id: string; visitor: string }>();
  if (!visit || visit.visitor !== getCookie(c, VISITOR_COOKIE)) return c.body(null, 204);
  const items = Object.entries(body.items ?? {}).slice(0, 60);
  const views = body.views ?? {};
  const keys = new Set([...items.map(([k]) => k), ...Object.keys(views).slice(0, 60)]);
  const msOf = (k: string) => Math.max(0, Math.min(Number((body.items ?? {})[k]) || 0, 10 * 60 * 1000));
  const stmts = [...keys]
    .filter((k) => k.length <= 300)
    .map((k) =>
      c.env.DB.prepare(
        'INSERT INTO visit_items (visit_id, item, ms, views) VALUES (?, ?, ?, ?) ON CONFLICT(visit_id, item) DO UPDATE SET ms = ms + excluded.ms, views = views + excluded.views',
      ).bind(visit.id, k, msOf(k), Math.max(0, Math.min(Number(views[k]) || 0, 100))),
    );
  const total = [...keys].reduce((n, k) => n + msOf(k), 0);
  stmts.push(c.env.DB.prepare('UPDATE visits SET total_ms = total_ms + ?, last_seen_at = ? WHERE id = ?').bind(total, now(), visit.id));
  await c.env.DB.batch(stmts);
  return c.body(null, 204);
});

// ---------- routes: comments and approvals ----------

type PublicComment = { id: string; item: string; x: number | null; y: number | null; parent_id: string | null; author_name: string; is_team: number; body: string; resolved: number; created_at: number };

publicApp.get('/p/:slug/_c', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const a = await access(c, p);
  if (!a.ok) return c.json({ error: 'locked' }, 401);
  const v = Number(c.req.query('v')) || 0;
  const [{ results: comments }, approval] = await Promise.all([
    c.env.DB.prepare(
      'SELECT id, item, x, y, parent_id, author_name, is_team, body, resolved, created_at FROM comments WHERE project_id = ? AND version_n = ? ORDER BY created_at',
    )
      .bind(p.id, v)
      .all<PublicComment>(),
    c.env.DB.prepare('SELECT status, name, created_at FROM approvals WHERE project_id = ? AND version_n = ? ORDER BY created_at DESC LIMIT 1').bind(p.id, v).first(),
  ]);
  return c.json({ comments, approval, allow: !!p.allow_comments });
});

publicApp.post('/p/:slug/_c', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.json({ error: 'bad origin' }, 403);
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const a = await access(c, p);
  if (!a.ok) return c.json({ error: 'locked' }, 401);
  if (!p.allow_comments) return c.json({ error: 'comments are off' }, 403);
  const b = await c.req.json<{ v?: number; item?: string; x?: number; y?: number; body?: string; parent_id?: string; name?: string; email?: string }>();
  const body = String(b.body ?? '').trim().slice(0, 2000);
  const name = String(b.name ?? '').trim().slice(0, 80);
  const email = (a.email || String(b.email ?? '').trim().toLowerCase()).slice(0, 200);
  const item = String(b.item ?? '').slice(0, 300);
  if (!body || !name || !item || (email && !validEmail(email))) return c.json({ error: 'invalid' }, 400);
  const v = Number(b.v) || 0;
  let parent: string | null = null;
  if (b.parent_id) {
    const row = await c.env.DB.prepare('SELECT id, parent_id FROM comments WHERE id = ? AND project_id = ?').bind(b.parent_id, p.id).first<{ id: string; parent_id: string | null }>();
    if (!row) return c.json({ error: 'invalid' }, 400);
    parent = row.parent_id ?? row.id;
  }
  const pos = (n: unknown) => (parent || typeof n !== 'number' || !Number.isFinite(n) ? null : Math.max(-1, Math.min(n, 100000)));
  const comment: PublicComment = { id: newId(), item, x: pos(b.x), y: pos(b.y), parent_id: parent, author_name: name, is_team: 0, body, resolved: 0, created_at: now() };
  await c.env.DB.prepare(
    'INSERT INTO comments (id, project_id, version_n, item, x, y, parent_id, author_name, author_email, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(comment.id, p.id, v, item, comment.x, comment.y, parent, name, email, body, comment.created_at)
    .run();
  notify(c.env, (pr) => c.executionCtx.waitUntil(pr), {
    type: 'comment',
    project: { id: p.id, title: p.title, slug: p.slug },
    text: t(c.env)('n.comment', { who: name, title: p.title, body: body.slice(0, 300) }),
    url: adminUrl(c.env, p.id),
    data: { name, email, body, item, version: v },
  });
  return c.json({ comment });
});

publicApp.post('/p/:slug/_a', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.json({ error: 'bad origin' }, 403);
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const a = await access(c, p);
  if (!a.ok) return c.json({ error: 'locked' }, 401);
  const b = await c.req.json<{ v?: number; status?: string; name?: string; email?: string; note?: string }>();
  const status = b.status === 'approved' ? 'approved' : b.status === 'changes' ? 'changes' : null;
  const name = String(b.name ?? '').trim().slice(0, 80);
  const email = (a.email || String(b.email ?? '').trim().toLowerCase()).slice(0, 200);
  const note = String(b.note ?? '').trim().slice(0, 2000);
  const v = Number(b.v) || 0;
  if (!status || !name || (email && !validEmail(email))) return c.json({ error: 'invalid' }, 400);
  const exists = await c.env.DB.prepare("SELECT 1 FROM versions WHERE project_id = ? AND n = ? AND status = 'ready'").bind(p.id, v).first();
  if (!exists) return c.json({ error: 'invalid' }, 400);
  await c.env.DB.prepare('INSERT INTO approvals (id, project_id, version_n, status, name, email, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(newId(), p.id, v, status, name, email, note, now())
    .run();
  notify(c.env, (pr) => c.executionCtx.waitUntil(pr), {
    type: 'approval',
    project: { id: p.id, title: p.title, slug: p.slug },
    text: t(c.env)(status === 'approved' ? 'n.approved' : 'n.changes', { who: name, title: p.title, v, note }),
    url: adminUrl(c.env, p.id),
    data: { status, name, email, note, version: v },
  });
  return c.json({ ok: true, status });
});

// ---------- routes: files ----------

publicApp.get('/p/:slug/assets/:name', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.text('Not found', 404);
  const a = await access(c, p);
  if (!a.ok) return c.text('Locked', 401);
  const name = cleanPath(c.req.param('name'));
  const obj = name ? await c.env.FILES.get(`${p.id}/_assets/${name}`) : null;
  if (!obj || !('body' in obj)) return c.text('Not found', 404);
  const headers = new Headers({ 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name!)}`, 'Cache-Control': 'private, max-age=300' });
  obj.writeHttpMetadata(headers);
  return new Response(obj.body, { headers });
});

// Prototype files: /p/<slug>/v/<n>/<path>
publicApp.get('/p/:slug/v/:n/*', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.text('Not found', 404);
  if (!(await access(c, p)).ok) return c.text('Locked', 401);
  const version = await findVersion(c.env, p, c.req.param('n'));
  if (!version) return c.text('Not found', 404);

  const prefix = `/p/${p.slug}/v/${version.n}/`;
  let rawPath: string;
  try {
    rawPath = decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length));
  } catch {
    return c.text('Bad request', 400);
  }
  const path = cleanPath(rawPath);
  const manifest: Manifest = JSON.parse(version.manifest ?? '{}');
  if (!path) {
    const entry = p.entry_file || manifest.entry || manifest.screens?.[0]?.file;
    return entry ? c.redirect(prefix + entry.split('/').map(encodeURIComponent).join('/'), 302) : c.text('Not found', 404);
  }
  if (HIDDEN_FILES.test(path)) return c.text('Not found', 404);

  const obj = await c.env.FILES.get(fileKey(p.id, version.id, path), { onlyIf: c.req.raw.headers });
  if (!obj) return c.text('Not found', 404);
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', p.password_hash || p.links_only ? 'private, max-age=3600' : 'public, max-age=86400');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  if (c.req.query('download') === '1' && p.allow_download && path === manifest.file) {
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${p.slug}${path.slice(path.lastIndexOf('.'))}`)}`);
  }
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers });
});

// ---------- routes: viewer pages ----------

/** Origins allowed to steer an embedded viewer (presenter view on the admin host, compare page here). */
function controlOrigins(env: Env, url: URL) {
  const proto = new URL(env.PUBLIC_ORIGIN).protocol;
  const admins = env.ADMIN_HOST.split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => `${h.startsWith('localhost') ? 'http:' : proto}//${h}`);
  return [url.origin, ...admins];
}

/** What every viewer page needs besides the content itself. */
async function viewerExtras(c: Ctx, p: Project, v: Version, a: Extract<Access, { ok: true }>) {
  const url = new URL(c.req.url);
  const bare = c.req.query('bare') === '1'; // just the content, no controls (presenter view)
  const embed = bare || c.req.query('embed') === '1';
  const [{ results: versions }, assets] = await Promise.all([
    c.env.DB.prepare("SELECT n, note, created_at FROM versions WHERE project_id = ? AND status = 'ready' ORDER BY n DESC").bind(p.id).all<{ n: number; note: string; created_at: number }>(),
    c.env.FILES.list({ prefix: `${p.id}/_assets/` }),
  ]);
  return {
    embed,
    bare,
    track: !embed && a.via !== 'presenter' && c.req.query('notrack') !== '1',
    comments: !!p.allow_comments && !embed,
    approve: !embed,
    email: a.email,
    watermark: p.watermark ? p.watermark.replaceAll('{email}', a.email ?? '').trim() : '',
    palette: parsePalette(p.palette || '[]'),
    assets: assets.objects.map((o: { key: string; size?: number }) => ({ name: o.key.slice(`${p.id}/_assets/`.length), size: o.size ?? 0 })),
    versions,
    pt: a.via === 'presenter' ? c.req.query('pt') : undefined,
    control: controlOrigins(c.env, url),
    follow: c.req.query('follow') === '1',
  };
}

/** Viewer page for /p/<project>, /p/<project>/<tab> (grid) and /p/<project>/<tab>/<screen>. */
async function viewer(c: Ctx) {
  const env = c.env;
  const p = await findProject(env, c.req.param('slug'));
  if (!p) return c.html(messagePage(env, t(env)('notFound')), 404);
  const a = await access(c, p);
  if (!a.ok) return refused(c, p, a);
  const version = await findVersion(env, p, c.req.query('v'));
  if (!version?.manifest) return c.html(messagePage(env, t(env)('notReady'), ogHead(env, p)), 404);
  const m = withSlugs(JSON.parse(version.manifest));
  const root = `/p/${p.slug}`;
  const keep = new URLSearchParams();
  for (const k of ['v', 'd', 'embed', 'bare', 'notrack', 'pt', 'po', 'follow']) {
    const val = c.req.query(k);
    if (val) keep.set(k, val);
  }
  const qs = keep.size ? `?${keep}` : '';
  const tabParam = c.req.param('tab');
  const screenParam = c.req.param('screen');
  const extras = await viewerExtras(c, p, version, a);

  // Presentations and PDFs: /p/<project>/<slide or page number>
  if (m.kind === 'deck' || m.kind === 'pdf') {
    if (screenParam || (tabParam && !/^[1-9]\d{0,3}$/.test(tabParam))) return c.redirect(root + qs, 302);
    return c.html(slidesPage(env, p, version, m, Number(tabParam ?? 1), extras), 200, { 'Cache-Control': 'no-store' });
  }

  let initial: { file?: string; tab?: string } = {};
  if (tabParam) {
    const tab = m.tabs.find((x) => x.slug === tabParam);
    const screen = tab && screenParam ? m.screens.find((s) => s.tab === tab.id && s.slug === screenParam) : null;
    if (!tab || (screenParam && !screen)) return c.redirect(root + qs, 302);
    initial = screen ? { file: screen.file } : { tab: tab.id };
  }
  return c.html(viewerPage(env, p, version, m, initial, extras), 200, { 'Cache-Control': 'no-store' });
}

// Two versions side by side: /p/<project>/compare?a=<n>&b=<n>
publicApp.get('/p/:slug/compare', async (c) => {
  const p = await findProject(c.env, c.req.param('slug'));
  if (!p) return c.html(messagePage(c.env, t(c.env)('notFound')), 404);
  const a = await access(c, p);
  if (!a.ok) return refused(c, p, a);
  const { results } = await c.env.DB.prepare("SELECT n FROM versions WHERE project_id = ? AND status = 'ready' ORDER BY n DESC").bind(p.id).all<{ n: number }>();
  const ns = results.map((r) => r.n);
  const pick = (q: string | undefined, fallback: number | undefined) => (q && ns.includes(Number(q)) ? Number(q) : fallback);
  const b = pick(c.req.query('b'), ns[0]);
  const old = pick(c.req.query('a'), ns.find((n) => n !== b));
  if (!b || !old) return c.redirect(`/p/${p.slug}`, 302);
  return c.html(comparePage(c.env, p, ns, old, b), 200, { 'Cache-Control': 'no-store' });
});

publicApp.get('/p/:slug', viewer);
publicApp.get('/p/:slug/:tab', viewer);
publicApp.get('/p/:slug/:tab/:screen', viewer);

// ---------- pages ----------

function ogHead(env: Env, p: Project, description = '') {
  const base = env.PUBLIC_ORIGIN.replace(/\/$/, '');
  const img = p.og_at ? `${base}/og/${p.slug}.png?t=${p.og_at}` : '';
  return [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${esc(env.BRAND_NAME)}">`,
    `<meta property="og:title" content="${esc(p.title)}">`,
    description || p.client ? `<meta property="og:description" content="${esc(description || p.client)}">` : '',
    `<meta property="og:url" content="${esc(`${base}/p/${p.slug}`)}">`,
    img ? `<meta property="og:image" content="${esc(img)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` : '',
    `<meta name="twitter:card" content="${img ? 'summary_large_image' : 'summary'}">`,
  ]
    .filter(Boolean)
    .join('\n');
}

function shell(env: Env, title: string, body: string, head = '') {
  return `<!doctype html>
<html lang="${langOf(env)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
${env.BRAND_LOGO_URL ? `<link rel="icon" href="${esc(env.BRAND_LOGO_URL)}">` : ''}
<link rel="stylesheet" href="/viewer/viewer.css">
<style>:root{--brand:${esc(env.BRAND_COLOR)}}</style>
${head}
</head>
${body}
</html>`;
}

const brandMark = (env: Env) =>
  `<span class="brand">${env.BRAND_LOGO_URL ? `<img src="${esc(env.BRAND_LOGO_URL)}" alt="">` : '<span class="dot"></span>'}<span>${esc(env.BRAND_NAME)}</span></span>`;

function messagePage(env: Env, message: string, head = '') {
  return shell(env, env.BRAND_NAME, `<body class="center"><div class="panel">${brandMark(env)}<p>${esc(message)}</p></div></body>`, head);
}

/** Tiny page that redirects with JavaScript, so link-preview bots read the project's preview tags. */
function redirectPage(env: Env, p: Project, to: string) {
  return shell(env, `${p.title} · ${env.BRAND_NAME}`, `<body class="center"><script>location.replace(${jsonForScript(to)})</script><noscript><a href="${esc(to)}">${esc(p.title)}</a></noscript></body>`, ogHead(env, p));
}

function gatePage(env: Env, p: Project, error: boolean) {
  const tr = t(env);
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="center">
<form class="panel" method="post" action="/p/${esc(p.slug)}/unlock">
  ${brandMark(env)}
  <h1>${esc(p.title)}</h1>
  <p class="muted">${tr('gateText')}</p>
  ${error ? `<p class="error">${tr('wrongPassword')}</p>` : ''}
  <input type="password" name="password" placeholder="${tr('password')}" autofocus required>
  <input type="hidden" name="back" class="back">
  <button>${tr('gateButton')}</button>
</form>
<script>document.querySelector('.back').value = location.pathname + location.search;</script>
</body>`,
    ogHead(env, p),
  );
}

function emailPage(env: Env, p: Project, error: boolean) {
  const tr = t(env);
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="center">
<form class="panel" method="post" action="/p/${esc(p.slug)}/email">
  ${brandMark(env)}
  <h1>${esc(p.title)}</h1>
  <p class="muted">${tr('emailGateText')}</p>
  ${error ? `<p class="error">${tr('invalidEmail')}</p>` : ''}
  <input type="email" name="email" placeholder="${tr('emailPlaceholder')}" autofocus required autocomplete="email">
  <input type="hidden" name="back" class="back">
  <button>${tr('gateButton')}</button>
</form>
<script>document.querySelector('.back').value = location.pathname + location.search;</script>
</body>`,
    ogHead(env, p),
  );
}

function portalGatePage(env: Env, portal: PortalRow, error: boolean) {
  const tr = t(env);
  return shell(
    env,
    `${portal.client} · ${env.BRAND_NAME}`,
    `<body class="center">
<form class="panel" method="post" action="/c/${esc(portal.slug)}/unlock">
  ${brandMark(env)}
  <h1>${esc(portal.client)}</h1>
  <p class="muted">${tr('portalGateText')}</p>
  ${error ? `<p class="error">${tr('wrongPassword')}</p>` : ''}
  <input type="password" name="password" placeholder="${tr('password')}" autofocus required>
  <button>${tr('gateButton')}</button>
</form>
</body>`,
  );
}

function portalPage(env: Env, portal: PortalRow, projects: (Project & { manifest: string })[]) {
  const tr = t(env);
  const lang = langOf(env);
  const date = (s: number) => new Date(s * 1000).toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: env.TIMEZONE || 'UTC' });
  const kind = (m: Manifest) => (m.kind === 'deck' ? tr('kindDeck') : m.kind === 'pdf' ? tr('kindPdf') : tr('kindPrototype'));
  const cards = projects
    .map((p) => {
      const m: Manifest = JSON.parse(p.manifest);
      return `<a class="pcard" href="/p/${esc(p.slug)}">
  <div class="pthumb">${p.og_at ? `<img src="/og/${esc(p.slug)}.png?t=${p.og_at}" alt="" loading="lazy">` : `<span>${esc(p.title.slice(0, 1))}</span>`}</div>
  <div class="pbody"><strong>${esc(p.title)}</strong><span>${esc(kind(m))} · ${esc(tr('updatedOn', { date: date(p.updated_at) }))}</span></div>
</a>`;
    })
    .join('');
  return shell(
    env,
    `${portal.client} · ${env.BRAND_NAME}`,
    `<body class="portal">
<header class="portal-head">${brandMark(env)}<div><h1>${esc(portal.client)}</h1><p class="muted">${esc(tr('portalCount', { n: projects.length }))}</p></div></header>
<main class="portal-grid">${cards || `<p class="muted">${tr('portalEmpty')}</p>`}</main>
</body>`,
  );
}

type Extras = Awaited<ReturnType<typeof viewerExtras>>;

function slidesPage(env: Env, p: Project, v: Version, m: Manifest, start: number, x: Extras) {
  const src = `/p/${p.slug}/v/${v.n}/${(m.file ?? '').split('/').map(encodeURIComponent).join('/')}`;
  const data = {
    kind: m.kind,
    title: p.title,
    client: p.client,
    root: `/p/${p.slug}`,
    start,
    version: v.n,
    src: x.pt ? `${src}?pt=${encodeURIComponent(x.pt)}` : src,
    download: p.allow_download ? `${src}?download=1` : null,
    w: m.w ?? 1920,
    h: m.h ?? 1080,
    // Speaker notes only leave the server when the admin allows it.
    slides: (m.slides ?? []).map((s) => (p.show_notes ? s : { title: s.title })),
    brand: { name: env.BRAND_NAME, logo: env.BRAND_LOGO_URL, home: env.BRAND_HOME_URL },
    t: clientStrings(langOf(env), 'v.'),
    ...x,
  };
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="viewer slides${x.embed ? ' embed' : ''}${x.bare ? ' bare' : ''}">
<div id="app"></div>
<script>window.VIEWER = ${jsonForScript(data)};</script>
<script src="/viewer/collab.js"></script>
<script type="module" src="/viewer/slides.js"></script>
</body>`,
    ogHead(env, p, translator(langOf(env))(m.kind === 'deck' ? 'kindDeck' : 'kindPdf')),
  );
}

function viewerPage(env: Env, p: Project, v: Version, manifest: SluggedManifest, initial: { file?: string; tab?: string }, x: Extras) {
  const data = {
    title: p.title,
    client: p.client,
    root: `/p/${p.slug}`,
    initial,
    base: `/p/${p.slug}/v/${v.n}/`,
    version: v.n,
    entry: p.entry_file || manifest.entry || manifest.screens[0]?.file || null,
    tabs: manifest.tabs,
    screens: manifest.screens,
    brand: { name: env.BRAND_NAME, logo: env.BRAND_LOGO_URL, home: env.BRAND_HOME_URL },
    t: clientStrings(langOf(env), 'v.'),
    ...x,
  };
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="viewer${x.embed ? ' embed' : ''}${x.bare ? ' bare' : ''}">
<div id="app"></div>
<script>window.VIEWER = ${jsonForScript(data)};</script>
<script src="/viewer/collab.js"></script>
<script src="/viewer/viewer.js" defer></script>
</body>`,
    ogHead(env, p, translator(langOf(env))('kindPrototype')),
  );
}

function comparePage(env: Env, p: Project, versions: number[], a: number, b: number) {
  const tr = t(env);
  const opts = (sel: number) => versions.map((n) => `<option value="${n}"${n === sel ? ' selected' : ''}>v${n}</option>`).join('');
  return shell(
    env,
    `${tr('compareTitle')} · ${p.title}`,
    `<body class="viewer compare">
<header class="bar"><div class="l">${brandMark(env)}<span class="ttl">${esc(p.title)}</span></div>
<div class="c"><select id="ca">${opts(a)}</select><span class="muted">↔</span><select id="cb">${opts(b)}</select></div>
<div class="r"><a class="ib" href="/p/${esc(p.slug)}" title="${esc(tr('close'))}">✕</a></div></header>
<main class="split"><iframe id="fa" src="/p/${esc(p.slug)}?v=${a}&embed=1&notrack=1"></iframe><iframe id="fb" src="/p/${esc(p.slug)}?v=${b}&embed=1&notrack=1"></iframe></main>
<script src="/viewer/compare.js"></script>
</body>`,
  );
}
