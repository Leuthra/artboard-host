import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  type Env,
  type Manifest,
  type Project,
  type Version,
  cleanPath,
  cookieAttrs,
  deletePrefix,
  esc,
  fileKey,
  hashPassword,
  jsonForScript,
  mimeFor,
  newId,
  now,
  safeEqual,
  sign,
  slugify,
  SLUG_RE,
  verify,
  withSlugs,
} from './lib';
import { type Key, clientStrings, langOf, translator } from './i18n';

const SESSION_TTL = 60 * 60 * 24 * 7;
/** Files per upload request. Keeps each request well under the Workers subrequest limit. */
const FILES_PER_REQUEST = 25;

// On https the "__Host-" prefix stops sibling subdomains from overwriting the cookie.
const sessionCookie = (url: URL) => (url.protocol === 'https:' ? '__Host-adm' : 'adm');

export const admin = new Hono<{ Bindings: Env }>();

// ---------- session ----------

// The session is "<expiry>.<signature>". The signature also covers ADMIN_PASSWORD, so changing the
// password ends every existing session.
const sessionData = (env: Env, exp: string) => `admin:${exp}:${env.ADMIN_PASSWORD}`;

async function makeSession(env: Env) {
  const exp = String(now() + SESSION_TTL);
  return `${exp}.${await sign(env.SESSION_SECRET, sessionData(env, exp))}`;
}

async function validSession(env: Env, value: string | undefined) {
  const [exp, sig] = (value ?? '').split('.');
  if (!exp || !sig || Number(exp) < now()) return false;
  return verify(env.SESSION_SECRET, sessionData(env, exp), sig);
}

/** Same-origin check for state-changing requests, on top of the SameSite=Strict cookie. */
function sameOrigin(req: Request) {
  const site = req.headers.get('Sec-Fetch-Site');
  if (site) return site === 'same-origin';
  const origin = req.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host === new URL(req.url).host;
  } catch {
    return false;
  }
}

// Every admin response: never framed (clickjacking), never cached.
admin.use('*', async (c, next) => {
  await next();
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Content-Security-Policy', "frame-ancestors 'none'");
  c.res.headers.set('Cache-Control', 'no-store');
  c.res.headers.set('Referrer-Policy', 'same-origin');
});

admin.get('/admin/login', (c) => c.html(loginPage(c.env, c.req.query('e') === '1')));

admin.post('/admin/login', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.text('Bad origin', 403);
  const form = await c.req.formData();
  const password = String(form.get('password') ?? '');
  if (!c.env.ADMIN_PASSWORD || !(await safeEqual(c.env.SESSION_SECRET, password, c.env.ADMIN_PASSWORD))) {
    await new Promise((r) => setTimeout(r, 600)); // makes each wrong guess slower; see README for rate limiting
    return c.redirect('/admin/login?e=1', 303);
  }
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${sessionCookie(url)}=${await makeSession(c.env)}; ${cookieAttrs(url, '/', SESSION_TTL, 'Strict')}`);
  return c.redirect('/admin', 303);
});

admin.use('/admin/*', async (c, next) => {
  if (!(await validSession(c.env, getCookie(c, sessionCookie(new URL(c.req.url)))))) {
    return c.req.path.startsWith('/admin/api/') ? c.json({ error: 'unauthorized' }, 401) : c.redirect('/admin/login', 303);
  }
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD' && !sameOrigin(c.req.raw)) return c.text('Bad origin', 403);
  await next();
});

admin.post('/admin/logout', (c) => {
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${sessionCookie(url)}=; ${cookieAttrs(url, '/', 0, 'Strict')}`);
  return c.redirect('/admin/login', 303);
});
admin.get('/admin', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, v.n AS current_n, (SELECT COUNT(*) FROM versions WHERE project_id = p.id AND status = 'ready') AS version_count
     FROM projects p LEFT JOIN versions v ON v.id = p.current_version_id ORDER BY p.updated_at DESC`,
  ).all<Project & { current_n: number | null; version_count: number }>();
  return c.html(listPage(c.env, results, c.req.query('e')));
});

admin.post('/admin/projects', async (c) => {
  const form = await c.req.formData();
  const title = String(form.get('title') ?? '').trim();
  const client = String(form.get('client') ?? '').trim();
  const slug = slugify(String(form.get('slug') ?? '') || title);
  if (!title || !SLUG_RE.test(slug)) return c.redirect('/admin?e=invalid', 303);
  const exists = await c.env.DB.prepare('SELECT 1 FROM projects WHERE slug = ?').bind(slug).first();
  if (exists) return c.redirect('/admin?e=slug', 303);
  const id = newId();
  const t = now();
  await c.env.DB.prepare('INSERT INTO projects (id, slug, title, client, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, slug, title, client, t, t)
    .run();
  return c.redirect(`/admin/projects/${id}`, 303);
});

async function getProject(env: Env, id: string) {
  return env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(id).first<Project>();
}

admin.get('/admin/projects/:id', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const { results: versions } = await c.env.DB.prepare('SELECT * FROM versions WHERE project_id = ? ORDER BY n DESC')
    .bind(project.id)
    .all<Version>();
  return c.html(projectPage(c.env, project, versions, c.req.query('e'), c.req.query('ok')));
});

admin.post('/admin/projects/:id/settings', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const form = await c.req.formData();
  const title = String(form.get('title') ?? '').trim() || project.title;
  const client = String(form.get('client') ?? '').trim();
  const slug = slugify(String(form.get('slug') ?? ''));
  if (!SLUG_RE.test(slug)) return c.redirect(`/admin/projects/${project.id}?e=slug`, 303);
  if (slug !== project.slug) {
    const taken = await c.env.DB.prepare('SELECT 1 FROM projects WHERE slug = ? AND id != ?').bind(slug, project.id).first();
    if (taken) return c.redirect(`/admin/projects/${project.id}?e=slug`, 303);
  }
  let passwordHash = project.password_hash;
  const newPassword = String(form.get('password') ?? '');
  if (form.get('remove_password') === '1') passwordHash = null;
  else if (newPassword) passwordHash = await hashPassword(newPassword);
  const entry = String(form.get('entry_file') ?? '') || null;
  await c.env.DB.prepare('UPDATE projects SET title = ?, client = ?, slug = ?, password_hash = ?, entry_file = ?, updated_at = ? WHERE id = ?')
    .bind(title, client, slug, passwordHash, entry, now(), project.id)
    .run();
  return c.redirect(`/admin/projects/${project.id}?ok=saved`, 303);
});

admin.post('/admin/projects/:id/delete', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  await deletePrefix(c.env.FILES, `${project.id}/`);
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM versions WHERE project_id = ?').bind(project.id),
    c.env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(project.id),
  ]);
  return c.redirect('/admin', 303);
});

// ---------- upload API (driven by public/admin/app.js) ----------

admin.post('/admin/api/projects/:id/versions', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.json({ error: 'not found' }, 404);
  const body = await c.req.json<{ note?: string; fileCount?: number; totalBytes?: number }>();
  const count = (v: unknown) => Math.max(0, Math.min(Number(v) || 0, 1e12));
  // Atomic counter: numbers are never reused, even after a version is deleted.
  const row = await c.env.DB.prepare('UPDATE projects SET last_version_n = last_version_n + 1 WHERE id = ? RETURNING last_version_n AS n')
    .bind(project.id)
    .first<{ n: number }>();
  const id = newId();
  await c.env.DB.prepare(
    'INSERT INTO versions (id, project_id, n, note, file_count, total_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, project.id, row!.n, String(body.note ?? '').slice(0, 200), count(body.fileCount), count(body.totalBytes), now())
    .run();
  return c.json({ id, n: row!.n, filesPerRequest: FILES_PER_REQUEST });
});

async function getVersion(env: Env, id: string) {
  return env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(id).first<Version>();
}

admin.put('/admin/api/versions/:vid/files', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  if (version.status !== 'uploading') return c.json({ error: 'version is finalized' }, 409);
  const form = await c.req.formData();
  const entries = [...form.entries()].filter((e): e is [string, File] => typeof e[1] !== 'string');
  if (entries.length > FILES_PER_REQUEST) return c.json({ error: 'too many files in one request' }, 413);
  const stored: string[] = [];
  for (const [rawPath, file] of entries) {
    const path = cleanPath(rawPath);
    if (!path) continue;
    await c.env.FILES.put(fileKey(version.project_id, version.id, path), file.stream(), {
      httpMetadata: { contentType: mimeFor(path) },
    });
    stored.push(path);
  }
  return c.json({ stored: stored.length });
});

admin.post('/admin/api/versions/:vid/finalize', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  if (version.status !== 'uploading') return c.json({ error: 'version is finalized' }, 409);
  const body = await c.req.json<{ manifest: Manifest }>();
  const m = body.manifest;
  if (!m || !Array.isArray(m.tabs) || !Array.isArray(m.screens)) return c.json({ error: 'bad manifest' }, 400);
  const manifest: Manifest = {
    source: m.source,
    tabs: m.tabs.slice(0, 200).map((t) => ({ id: String(t.id).slice(0, 80), name: String(t.name).slice(0, 120) })),
    screens: m.screens
      .slice(0, 5000)
      .map((s) => ({ file: cleanPath(String(s.file)) ?? '', title: String(s.title).slice(0, 160), tab: String(s.tab).slice(0, 80), w: Number(s.w) || 1440, h: Number(s.h) || 900 }))
      .filter((s) => s.file),
    entry: m.entry ? cleanPath(String(m.entry)) : null,
  };
  // A finished upload goes live right away; older versions stay available to roll back to.
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE versions SET status = 'ready', manifest = ? WHERE id = ?").bind(JSON.stringify(manifest), version.id),
    c.env.DB.prepare('UPDATE projects SET current_version_id = ?, updated_at = ? WHERE id = ?').bind(version.id, now(), version.project_id),
  ]);
  return c.json({ ok: true });
});

admin.post('/admin/api/versions/:vid/activate', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version || version.status !== 'ready') return c.json({ error: 'not found' }, 404);
  await c.env.DB.prepare('UPDATE projects SET current_version_id = ?, updated_at = ? WHERE id = ?')
    .bind(version.id, now(), version.project_id)
    .run();
  return c.json({ ok: true });
});

admin.delete('/admin/api/versions/:vid', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  const project = await getProject(c.env, version.project_id);
  if (project?.current_version_id === version.id) return c.json({ error: 'This version is live. Activate another one first.' }, 409);
  await deletePrefix(c.env.FILES, `${version.project_id}/${version.id}/`);
  await c.env.DB.prepare('DELETE FROM versions WHERE id = ?').bind(version.id).run();
  return c.json({ ok: true });
});

// ---------- pages ----------

const ERRORS: Record<string, Key> = { invalid: 'errInvalid', slug: 'errSlug' };

function ui(env: Env) {
  const lang = langOf(env);
  const tz = env.TIMEZONE || 'UTC';
  const locale = lang === 'id' ? 'id-ID' : 'en-GB';
  return {
    lang,
    t: translator(lang),
    date: (t: number) =>
      new Date(t * 1000).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz }),
  };
}

const fmtBytes = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);

function layout(env: Env, title: string, body: string, opts: { bare?: boolean } = {}) {
  const { lang, t } = ui(env);
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · ${esc(env.BRAND_NAME)}</title>
<link rel="stylesheet" href="/admin/admin.css">
<style>:root{--brand:${esc(env.BRAND_COLOR)}}</style>
</head>
<body${opts.bare ? ' class="bare"' : ''}>
${
  opts.bare
    ? ''
    : `<header class="top">
  <a class="brand" href="/admin">${env.BRAND_LOGO_URL ? `<img src="${esc(env.BRAND_LOGO_URL)}" alt="">` : '<span class="dot"></span>'}${esc(env.BRAND_NAME)}</a>
  <form method="post" action="/admin/logout"><button class="link">${t('signOut')}</button></form>
</header>`
}
<main>${body}</main>
</body>
</html>`;
}

function loginPage(env: Env, error: boolean) {
  const { t } = ui(env);
  return layout(
    env,
    t('signIn'),
    `<form class="card login" method="post" action="/admin/login">
  <h1>${esc(env.BRAND_NAME)}</h1>
  <p class="muted">${t('signInText')}</p>
  ${error ? `<p class="error">${t('wrongPassword')}</p>` : ''}
  <label>${t('password')}<input type="password" name="password" autofocus required autocomplete="current-password"></label>
  <button class="primary">${t('signIn')}</button>
</form>`,
    { bare: true },
  );
}

function listPage(env: Env, projects: (Project & { current_n: number | null; version_count: number })[], error?: string) {
  const { t, date } = ui(env);
  const rows = projects
    .map(
      (p) => `<tr>
  <td><a href="/admin/projects/${p.id}"><strong>${esc(p.title)}</strong></a><div class="muted small">${esc(p.client)}</div></td>
  <td><code>/p/${esc(p.slug)}</code></td>
  <td>${p.current_n ? `v${p.current_n}` : `<span class="muted">${t('noneYet')}</span>`} <span class="muted small">${t('versionCount', { n: p.version_count })}</span></td>
  <td>${p.password_hash ? t('passwordProtected') : t('public')}</td>
  <td class="muted small">${date(p.updated_at)}</td>
</tr>`,
    )
    .join('');
  return layout(
    env,
    t('prototypes'),
    `<div class="head"><h1>${t('prototypes')}</h1></div>
${error ? `<p class="error">${esc(t(ERRORS[error] ?? 'errGeneric'))}</p>` : ''}
<form class="card inline" method="post" action="/admin/projects">
  <label>${t('title')}<input name="title" required placeholder="Acme Redesign"></label>
  <label>${t('client')}<input name="client" placeholder="Acme Inc."></label>
  <label><span>${t('link')} <span class="muted small">${t('optional')}</span></span><input name="slug" placeholder="acme-redesign" pattern="[a-z0-9-]*"></label>
  <button class="primary">${t('createPrototype')}</button>
</form>
${
  projects.length
    ? `<table class="list"><thead><tr><th>${t('colPrototype')}</th><th>${t('colLink')}</th><th>${t('colLive')}</th><th>${t('colAccess')}</th><th>${t('colUpdated')}</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="muted empty">${t('emptyList')}</p>`
}`,
  );
}

function projectPage(env: Env, p: Project, versions: Version[], error?: string, ok?: string) {
  const { lang, t, date } = ui(env);
  const link = `${env.PUBLIC_ORIGIN.replace(/\/$/, '')}/p/${p.slug}`;
  const current = versions.find((v) => v.id === p.current_version_id);
  const manifest = current?.manifest ? withSlugs(JSON.parse(current.manifest)) : null;
  const tabName = new Map(manifest?.tabs.map((x) => [x.id, x.name]) ?? []);
  const entryOptions = manifest
    ? manifest.screens
        .map(
          (s) =>
            `<option value="${esc(s.file)}"${s.file === p.entry_file ? ' selected' : ''}>${esc(tabName.get(s.tab) ?? s.tab)} › ${esc(s.title)}</option>`,
        )
        .join('')
    : '';
  const versionRows = versions
    .map((v) => {
      const m: Manifest | null = v.manifest ? JSON.parse(v.manifest) : null;
      const live = v.id === p.current_version_id;
      return `<tr data-version="${v.id}">
  <td><strong>v${v.n}</strong> ${live ? `<span class="badge">${t('live')}</span>` : ''}${v.status !== 'ready' ? `<span class="badge warn">${t('unfinished')}</span>` : ''}</td>
  <td>${esc(v.note) || '<span class="muted">—</span>'}</td>
  <td class="muted small">${m ? `${t('versionStats', { tabs: m.tabs.length, screens: m.screens.length })} · ` : ''}${t('files', { n: v.file_count })} · ${fmtBytes(v.total_bytes)}</td>
  <td class="muted small">${date(v.created_at)}</td>
  <td class="actions">
    ${v.status === 'ready' ? `<a class="btn small" target="_blank" rel="noopener" href="${esc(link)}?v=${v.n}">${t('view')}</a>` : ''}
    ${v.status === 'ready' && !live ? `<button class="btn small" data-activate="${v.id}">${t('makeLive')}</button>` : ''}
    ${!live ? `<button class="btn small danger" data-delete="${v.id}">${t('delete')}</button>` : ''}
  </td>
</tr>`;
    })
    .join('');

  return layout(
    env,
    p.title,
    `<div class="head">
  <div><a class="muted small" href="/admin">${t('backToAll')}</a><h1>${esc(p.title)}</h1><div class="muted">${esc(p.client)}</div></div>
</div>
${error ? `<p class="error">${esc(t(ERRORS[error] ?? 'errGeneric'))}</p>` : ''}
${ok ? `<p class="ok">${t('saved')}</p>` : ''}

<section class="card share">
  <div>
    <div class="muted small">${t('clientLink')} · ${p.password_hash ? t('passwordProtected') : t('public')}</div>
    <a class="share-link" href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a>
  </div>
  <button class="btn" data-copy="${esc(link)}">${t('copyLink')}</button>
</section>

<section class="card">
  <h2>${t('uploadTitle')}</h2>
  <p class="muted">${t('uploadText')}</p>
  <div id="drop" class="drop" tabindex="0">
    <input type="file" id="zip" accept=".zip,application/zip" hidden>
    <strong>${t('dropZip')}</strong> ${t('or')} <button type="button" class="link" id="pick">${t('chooseFile')}</button>
  </div>
  <label class="note"><span>${t('versionNote')} <span class="muted small">${t('optional')}</span></span><input id="note" placeholder="${esc(t('versionNotePlaceholder'))}"></label>
  <div id="progress" hidden><div class="bar"><span></span></div><div class="muted small" id="status"></div></div>
</section>

<section class="card">
  <h2>${t('versions')}</h2>
  ${versions.length ? `<table class="list"><tbody>${versionRows}</tbody></table>` : `<p class="muted">${t('noVersions')}</p>`}
</section>

<form class="card" method="post" action="/admin/projects/${p.id}/settings">
  <h2>${t('settings')}</h2>
  <div class="grid">
    <label>${t('title')}<input name="title" value="${esc(p.title)}" required></label>
    <label>${t('client')}<input name="client" value="${esc(p.client)}"></label>
    <label>${t('link')}<input name="slug" value="${esc(p.slug)}" pattern="[a-z0-9-]+" required></label>
    <label>${t('firstScreen')}
      <select name="entry_file"><option value="">${t('firstScreenAuto')}</option>${entryOptions}</select>
    </label>
    <label><span>${p.password_hash ? t('changePassword') : t('password')} <span class="muted small">${p.password_hash ? t('keepPassword') : t('noPasswordHint')}</span></span>
      <input name="password" type="text" autocomplete="off" placeholder="${p.password_hash ? '••••••' : esc(t('noPassword'))}">
    </label>
    ${p.password_hash ? `<label class="check"><input type="checkbox" name="remove_password" value="1"> ${t('removePassword')}</label>` : ''}
  </div>
  <button class="primary">${t('save')}</button>
</form>

<form class="danger-zone" method="post" action="/admin/projects/${p.id}/delete" data-confirm="${esc(t('confirmDeletePrototype'))}">
  <button class="btn danger">${t('deletePrototype')}</button>
</form>

<script>window.PROJECT = ${jsonForScript({ id: p.id })}; window.T = ${jsonForScript(clientStrings(lang, 'a.'))};</script>
<script type="module" src="/admin/app.js"></script>`,
  );
}
