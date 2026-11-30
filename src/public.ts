import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  type Env,
  type Manifest,
  type Project,
  type Version,
  checkPassword,
  cleanPath,
  cookieAttrs,
  esc,
  fileKey,
  jsonForScript,
  now,
  sign,
  type SluggedManifest,
  verify,
  withSlugs,
} from './lib';
import { clientStrings, langOf, translator } from './i18n';

export const publicApp = new Hono<{ Bindings: Env }>();

const GATE_COOKIE = 'g';
const GATE_TTL = 60 * 60 * 24 * 30;
/** Export files that are only useful to the design tool, never served to clients. */
const HIDDEN_FILES = /(^|\/)canvas\.json$|\.md$/i;

// The gate cookie is "<expiry>.<signature>". The signature covers the password hash, so changing the
// password signs everyone out.
const gateData = (p: Project, exp: string) => `gate:${p.id}:${p.password_hash}:${exp}`;

async function gateCookie(env: Env, p: Project) {
  const exp = String(now() + GATE_TTL);
  return `${exp}.${await sign(env.SESSION_SECRET, gateData(p, exp))}`;
}

async function unlocked(env: Env, p: Project, cookie: string | undefined) {
  if (!p.password_hash) return true;
  const [exp, sig] = (cookie ?? '').split('.');
  if (!exp || !sig || Number(exp) < now()) return false;
  return verify(env.SESSION_SECRET, gateData(p, exp), sig);
}

async function findProject(env: Env, slug: string) {
  return env.DB.prepare('SELECT * FROM projects WHERE slug = ?').bind(slug).first<Project>();
}

async function findVersion(env: Env, p: Project, n?: string) {
  if (n && /^\d+$/.test(n)) {
    return env.DB.prepare("SELECT * FROM versions WHERE project_id = ? AND n = ? AND status = 'ready'").bind(p.id, Number(n)).first<Version>();
  }
  if (!p.current_version_id) return null;
  return env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(p.current_version_id).first<Version>();
}

publicApp.get('/', (c) => (c.env.BRAND_HOME_URL ? c.redirect(c.env.BRAND_HOME_URL, 302) : c.html(messagePage(c.env, translator(langOf(c.env))('nothingHere')), 404)));

type Ctx = Context<{ Bindings: Env }>;

/** Viewer page for /p/<project>, /p/<project>/<tab> (grid) and /p/<project>/<tab>/<screen>. */
async function viewer(c: Ctx) {
  const env: Env = c.env;
  const project = await findProject(env, c.req.param('slug') ?? '');
  if (!project) return c.html(messagePage(env, translator(langOf(env))('notFound')), 404);
  if (!(await unlocked(env, project, getCookie(c, GATE_COOKIE)))) return c.html(gatePage(env, project, false), 401);
  const version = await findVersion(env, project, c.req.query('v'));
  if (!version?.manifest) return c.html(messagePage(env, translator(langOf(env))('notReady')), 404);
  const m = withSlugs(JSON.parse(version.manifest));
  const root = `/p/${project.slug}`;
  const keep = new URLSearchParams();
  for (const k of ['v', 'd']) {
    const val = c.req.query(k);
    if (val) keep.set(k, val);
  }
  const qs = keep.size ? `?${keep}` : '';

  const tabParam = c.req.param('tab');
  const screenParam = c.req.param('screen');
  let initial: { file?: string; tab?: string } = {};
  if (tabParam) {
    const tab = m.tabs.find((t) => t.slug === tabParam);
    const screen = tab && screenParam ? m.screens.find((s) => s.tab === tab.id && s.slug === screenParam) : null;
    if (!tab || (screenParam && !screen)) return c.redirect(root + qs, 302);
    initial = screen ? { file: screen.file } : { tab: tab.id };
  }
  return c.html(viewerPage(env, project, version, m, initial), 200, { 'Cache-Control': 'no-store' });
}

publicApp.post('/p/:slug/unlock', async (c) => {
  const project = await findProject(c.env, c.req.param('slug'));
  if (!project) return c.notFound();
  const form = await c.req.formData();
  const password = String(form.get('password') ?? '');
  if (!project.password_hash || !(await checkPassword(password, project.password_hash))) {
    await new Promise((r) => setTimeout(r, 600));
    return c.html(gatePage(c.env, project, true), 401);
  }
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${GATE_COOKIE}=${await gateCookie(c.env, project)}; ${cookieAttrs(url, `/p/${project.slug}`, GATE_TTL)}`);
  const back = String(form.get('back') ?? '');
  const root = `/p/${project.slug}`;
  const safe = (back === root || back.startsWith(`${root}/`) || back.startsWith(`${root}?`)) && !back.includes('//');
  return c.redirect(safe ? back : root, 303);
});

// Prototype files: /p/<slug>/v/<n>/<path>
publicApp.get('/p/:slug/v/:n/*', async (c) => {
  const project = await findProject(c.env, c.req.param('slug'));
  if (!project) return c.text('Not found', 404);
  if (!(await unlocked(c.env, project, getCookie(c, GATE_COOKIE)))) return c.text('Locked', 401);
  const version = await findVersion(c.env, project, c.req.param('n'));
  if (!version) return c.text('Not found', 404);

  const prefix = `/p/${project.slug}/v/${version.n}/`;
  let rawPath: string;
  try {
    rawPath = decodeURIComponent(new URL(c.req.url).pathname.slice(prefix.length));
  } catch {
    return c.text('Bad request', 400);
  }
  const path = cleanPath(rawPath);
  if (!path) {
    const manifest: Manifest = JSON.parse(version.manifest ?? '{}');
    const entry = project.entry_file || manifest.entry || manifest.screens?.[0]?.file;
    return entry ? c.redirect(prefix + entry.split('/').map(encodeURIComponent).join('/'), 302) : c.text('Not found', 404);
  }
  if (HIDDEN_FILES.test(path)) return c.text('Not found', 404);

  const obj = await c.env.FILES.get(fileKey(project.id, version.id, path), { onlyIf: c.req.raw.headers });
  if (!obj) return c.text('Not found', 404);

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  headers.set('Cache-Control', project.password_hash ? 'private, max-age=3600' : 'public, max-age=86400');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  if (!('body' in obj)) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { headers });
});

publicApp.get('/p/:slug', viewer);
publicApp.get('/p/:slug/:tab', viewer);
publicApp.get('/p/:slug/:tab/:screen', viewer);

// ---------- pages ----------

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

function messagePage(env: Env, message: string) {
  return shell(env, env.BRAND_NAME, `<body class="center"><div class="panel">${brandMark(env)}<p>${esc(message)}</p></div></body>`);
}

function gatePage(env: Env, p: Project, error: boolean) {
  const t = translator(langOf(env));
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="center">
<form class="panel" method="post" action="/p/${esc(p.slug)}/unlock">
  ${brandMark(env)}
  <h1>${esc(p.title)}</h1>
  <p class="muted">${t('gateText')}</p>
  ${error ? `<p class="error">${t('wrongPassword')}</p>` : ''}
  <input type="password" name="password" placeholder="${t('password')}" autofocus required>
  <input type="hidden" name="back" id="back">
  <button>${t('gateButton')}</button>
</form>
<script>document.getElementById('back').value = location.pathname + location.search;</script>
</body>`,
  );
}

function viewerPage(env: Env, p: Project, v: Version, manifest: SluggedManifest, initial: { file?: string; tab?: string }) {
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
  };
  return shell(
    env,
    `${p.title} · ${env.BRAND_NAME}`,
    `<body class="viewer">
<div id="app"></div>
<script>window.VIEWER = ${jsonForScript(data)};</script>
<script src="/viewer/viewer.js" defer></script>
</body>`,
  );
}
