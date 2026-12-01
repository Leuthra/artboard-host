import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { type Role, type User, ROLES, SESSION_TTL, actorName, audit, can, makeSession, sessionUser, signIn } from './auth';
import {
  type Env,
  type Manifest,
  type Project,
  type Version,
  cleanPath,
  cookieAttrs,
  deletePrefix,
  fileKey,
  hashPassword,
  mimeFor,
  newId,
  now,
  parsePalette,
  randomToken,
  slugify,
  SLUG_RE,
  validEmail,
} from './lib';
import * as ui from './admin-ui';
import { presenterToken } from './public';

/** Files per upload request. Keeps each request well under the Workers subrequest limit. */
const FILES_PER_REQUEST = 25;
const MAX_ASSET_BYTES = 100e6;

type AppEnv = { Bindings: Env; Variables: { user: User } };
export const admin = new Hono<AppEnv>();

// On https the "__Host-" prefix stops sibling subdomains from overwriting the cookie.
const sessionCookie = (url: URL) => (url.protocol === 'https:' ? '__Host-adm' : 'adm');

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

// ---------- sign in ----------

admin.get('/admin/login', (c) => c.html(ui.loginPage(c.env, c.req.query('e') === '1')));

admin.post('/admin/login', async (c) => {
  if (!sameOrigin(c.req.raw)) return c.text('Bad origin', 403);
  const form = await c.req.formData();
  const user = await signIn(c.env, String(form.get('email') ?? ''), String(form.get('password') ?? ''));
  if (!user) {
    await new Promise((r) => setTimeout(r, 600)); // makes each wrong guess slower; see README for rate limiting
    return c.redirect('/admin/login?e=1', 303);
  }
  await audit(c.env, user, 'signed in');
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${sessionCookie(url)}=${await makeSession(c.env, user)}; ${cookieAttrs(url, '/', SESSION_TTL, 'Strict')}`);
  return c.redirect('/admin', 303);
});

/** Minimum role for state-changing requests. Viewers may only comment; admins own team and activity. */
function requiredRole(path: string): Role {
  if (/^\/admin\/(team|activity)/.test(path) || /^\/admin\/projects\/[^/]+\/delete$/.test(path)) return 'admin';
  if (/^\/admin\/(comments\/|logout$|account$)/.test(path)) return 'viewer';
  return 'editor';
}

admin.use('/admin/*', async (c, next) => {
  const url = new URL(c.req.url);
  const user = await sessionUser(c.env, getCookie(c, sessionCookie(url)));
  if (!user) return c.req.path.startsWith('/admin/api/') ? c.json({ error: 'unauthorized' }, 401) : c.redirect('/admin/login', 303);
  const writes = c.req.method !== 'GET' && c.req.method !== 'HEAD';
  if (writes && !sameOrigin(c.req.raw)) return c.text('Bad origin', 403);
  const need: Role = writes ? requiredRole(c.req.path) : /^\/admin\/(team|activity)/.test(c.req.path) ? 'admin' : 'viewer';
  if (!can(user, need)) return c.req.path.startsWith('/admin/api/') ? c.json({ error: 'forbidden' }, 403) : c.html(ui.forbiddenPage(c.env, user), 403);
  c.set('user', user);
  await next();
});

admin.post('/admin/logout', (c) => {
  const url = new URL(c.req.url);
  c.header('Set-Cookie', `${sessionCookie(url)}=; ${cookieAttrs(url, '/', 0, 'Strict')}`);
  return c.redirect('/admin/login', 303);
});

// ---------- own account ----------

admin.get('/admin/account', (c) => c.html(ui.accountPage(c.env, c.get('user'), c.req.query('ok'), c.req.query('e'))));

admin.post('/admin/account', async (c) => {
  const user = c.get('user');
  if (user.id === 'owner') return c.redirect('/admin/account?e=owner', 303);
  const form = await c.req.formData();
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  const password = String(form.get('password') ?? '');
  if (password && password.length < 10) return c.redirect('/admin/account?e=short', 303);
  if (password) await c.env.DB.prepare('UPDATE users SET name = ?, password_hash = ? WHERE id = ?').bind(name, await hashPassword(password), user.id).run();
  else await c.env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, user.id).run();
  await audit(c.env, user, password ? 'changed own password' : 'updated own name');
  // A new password ends the session (the signature covers it); sign in again.
  return c.redirect(password ? '/admin/login' : '/admin/account?ok=1', 303);
});

// ---------- projects ----------

admin.get('/admin', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.*, v.n AS current_n, v.manifest AS current_manifest,
       (SELECT COUNT(*) FROM versions WHERE project_id = p.id AND status = 'ready') AS version_count,
       (SELECT COUNT(*) FROM visits WHERE project_id = p.id) AS visit_count,
       (SELECT COUNT(*) FROM comments WHERE project_id = p.id AND parent_id IS NULL AND resolved = 0) AS open_comments,
       (SELECT status FROM approvals WHERE project_id = p.id AND version_n = v.n ORDER BY created_at DESC LIMIT 1) AS approval
     FROM projects p LEFT JOIN versions v ON v.id = p.current_version_id ORDER BY p.updated_at DESC`,
  ).all<ui.ProjectRow>();
  return c.html(ui.listPage(c.env, c.get('user'), results, c.req.query('e')));
});

admin.post('/admin/projects', async (c) => {
  const form = await c.req.formData();
  const title = String(form.get('title') ?? '').trim().slice(0, 160);
  const client = String(form.get('client') ?? '').trim().slice(0, 120);
  const slug = slugify(String(form.get('slug') ?? '') || title);
  if (!title || !SLUG_RE.test(slug)) return c.redirect('/admin?e=invalid', 303);
  const exists = await c.env.DB.prepare('SELECT 1 FROM projects WHERE slug = ?').bind(slug).first();
  if (exists) return c.redirect('/admin?e=slug', 303);
  const id = newId();
  const t = now();
  await c.env.DB.prepare('INSERT INTO projects (id, slug, title, client, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, slug, title, client, t, t)
    .run();
  await audit(c.env, c.get('user'), 'created prototype', id, title);
  return c.redirect(`/admin/projects/${id}`, 303);
});

async function getProject(env: Env, id: string | undefined) {
  return env.DB.prepare('SELECT * FROM projects WHERE id = ?').bind(id ?? '').first<Project>();
}

admin.get('/admin/projects/:id', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const db = c.env.DB;
  const id = project.id;
  const [versions, links, comments, approvals, summary, visits, assets] = await Promise.all([
    db.prepare('SELECT * FROM versions WHERE project_id = ? ORDER BY n DESC').bind(id).all<Version>(),
    db
      .prepare(
        `SELECT l.*, (SELECT COUNT(*) FROM visits WHERE link_id = l.id) AS visits, (SELECT MAX(last_seen_at) FROM visits WHERE link_id = l.id) AS last_seen
         FROM share_links l WHERE project_id = ? ORDER BY created_at DESC`,
      )
      .bind(id)
      .all<ui.LinkRow>(),
    db.prepare('SELECT * FROM comments WHERE project_id = ? ORDER BY created_at').bind(id).all<ui.CommentRow>(),
    db.prepare('SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC LIMIT 50').bind(id).all<ui.ApprovalRow>(),
    db
      .prepare('SELECT COUNT(*) AS visits, COUNT(DISTINCT visitor) AS visitors, COALESCE(SUM(total_ms), 0) AS ms, MAX(last_seen_at) AS last FROM visits WHERE project_id = ?')
      .bind(id)
      .first<ui.Summary>(),
    db
      .prepare(
        `SELECT v.*, l.label AS link_label, (SELECT COUNT(*) FROM visit_items WHERE visit_id = v.id) AS items
         FROM visits v LEFT JOIN share_links l ON l.id = v.link_id WHERE v.project_id = ? ORDER BY v.started_at DESC LIMIT 50`,
      )
      .bind(id)
      .all<ui.VisitRow>(),
    c.env.FILES.list({ prefix: `${id}/_assets/` }),
  ]);
  const current = versions.results.find((v) => v.id === project.current_version_id);
  const items = current
    ? (
        await db
          .prepare(
            `SELECT i.item, SUM(i.ms) AS ms, SUM(i.views) AS views, COUNT(DISTINCT i.visit_id) AS visits
             FROM visit_items i JOIN visits v ON v.id = i.visit_id WHERE v.project_id = ? AND v.version_n = ?
             GROUP BY i.item ORDER BY ms DESC LIMIT 40`,
          )
          .bind(id, current.n)
          .all<ui.ItemRow>()
      ).results
    : [];
  return c.html(
    ui.projectPage(c.env, c.get('user'), project, {
      versions: versions.results,
      links: links.results,
      comments: comments.results,
      approvals: approvals.results,
      summary: summary ?? { visits: 0, visitors: 0, ms: 0, last: null },
      visits: visits.results,
      items,
      assets: assets.objects.map((o: { key: string; size?: number }) => ({ name: o.key.slice(`${id}/_assets/`.length), size: o.size ?? 0 })),
      error: c.req.query('e'),
      ok: c.req.query('ok'),
    }),
  );
});

admin.post('/admin/projects/:id/settings', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const form = await c.req.formData();
  const title = String(form.get('title') ?? '').trim().slice(0, 160) || project.title;
  const client = String(form.get('client') ?? '').trim().slice(0, 120);
  const slug = slugify(String(form.get('slug') ?? ''));
  if (!SLUG_RE.test(slug)) return c.redirect(`/admin/projects/${project.id}?e=slug#settings`, 303);
  if (slug !== project.slug) {
    const taken = await c.env.DB.prepare('SELECT 1 FROM projects WHERE slug = ? AND id != ?').bind(slug, project.id).first();
    if (taken) return c.redirect(`/admin/projects/${project.id}?e=slug#settings`, 303);
  }
  let passwordHash = project.password_hash;
  const newPassword = String(form.get('password') ?? '');
  if (form.get('remove_password') === '1') passwordHash = null;
  else if (newPassword) passwordHash = await hashPassword(newPassword);
  const flag = (k: string) => (form.get(k) === '1' ? 1 : 0);
  await c.env.DB.prepare(
    `UPDATE projects SET title = ?, client = ?, slug = ?, password_hash = ?, entry_file = ?, show_notes = ?, links_only = ?,
       allow_comments = ?, allow_download = ?, watermark = ?, palette = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(
      title,
      client,
      slug,
      passwordHash,
      String(form.get('entry_file') ?? '') || null,
      flag('show_notes'),
      flag('links_only'),
      flag('allow_comments'),
      flag('allow_download'),
      String(form.get('watermark') ?? '').trim().slice(0, 120),
      JSON.stringify(parsePalette(String(form.get('palette') ?? ''))),
      now(),
      project.id,
    )
    .run();
  await audit(c.env, c.get('user'), 'changed settings', project.id, newPassword ? 'password changed' : form.get('remove_password') === '1' ? 'password removed' : '');
  return c.redirect(`/admin/projects/${project.id}?ok=saved#settings`, 303);
});

admin.post('/admin/projects/:id/delete', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  await deletePrefix(c.env.FILES, `${project.id}/`);
  const db = c.env.DB;
  const id = project.id;
  await db.batch([
    db.prepare('DELETE FROM visit_items WHERE visit_id IN (SELECT id FROM visits WHERE project_id = ?)').bind(id),
    ...['visits', 'comments', 'approvals', 'share_links', 'versions'].map((t) => db.prepare(`DELETE FROM ${t} WHERE project_id = ?`).bind(id)),
    db.prepare('DELETE FROM projects WHERE id = ?').bind(id),
  ]);
  await audit(c.env, c.get('user'), 'deleted prototype', null, project.title);
  return c.redirect('/admin', 303);
});

// ---------- share links ----------

admin.post('/admin/projects/:id/links', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const form = await c.req.formData();
  const days = Number(form.get('expires_days') ?? 0);
  const label = String(form.get('label') ?? '').trim().slice(0, 80);
  await c.env.DB.prepare('INSERT INTO share_links (id, project_id, token, label, require_email, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(newId(), project.id, randomToken(), label, form.get('require_email') === '1' ? 1 : 0, days > 0 ? now() + Math.min(days, 3650) * 86400 : null, now())
    .run();
  await audit(c.env, c.get('user'), 'created share link', project.id, label);
  return c.redirect(`/admin/projects/${project.id}?ok=link#links`, 303);
});

admin.post('/admin/links/:lid/revoke', async (c) => {
  const link = await c.env.DB.prepare('SELECT * FROM share_links WHERE id = ?').bind(c.req.param('lid')).first<{ id: string; project_id: string; label: string }>();
  if (!link) return c.notFound();
  await c.env.DB.prepare('UPDATE share_links SET revoked = 1 WHERE id = ?').bind(link.id).run();
  await audit(c.env, c.get('user'), 'revoked share link', link.project_id, link.label);
  return c.redirect(`/admin/projects/${link.project_id}#links`, 303);
});

// ---------- comments (team side) ----------

admin.post('/admin/comments/:cid/reply', async (c) => {
  const parent = await c.env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(c.req.param('cid')).first<ui.CommentRow>();
  if (!parent) return c.notFound();
  const form = await c.req.formData();
  const body = String(form.get('body') ?? '').trim().slice(0, 4000);
  const user = c.get('user');
  if (body) {
    const root = parent.parent_id ?? parent.id;
    await c.env.DB.prepare(
      'INSERT INTO comments (id, project_id, version_n, item, parent_id, author_name, author_email, is_team, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
    )
      .bind(newId(), parent.project_id, parent.version_n, parent.item, root, actorName(user), user.email, body, now())
      .run();
    await audit(c.env, user, 'replied to comment', parent.project_id);
  }
  return c.redirect(`/admin/projects/${parent.project_id}#comments`, 303);
});

admin.post('/admin/comments/:cid/resolve', async (c) => {
  const comment = await c.env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(c.req.param('cid')).first<ui.CommentRow>();
  if (!comment) return c.notFound();
  const form = await c.req.formData();
  const resolved = form.get('resolved') === '0' ? 0 : 1;
  await c.env.DB.prepare('UPDATE comments SET resolved = ? WHERE id = ? OR parent_id = ?').bind(resolved, comment.id, comment.id).run();
  await audit(c.env, c.get('user'), resolved ? 'resolved comment' : 'reopened comment', comment.project_id);
  return c.redirect(`/admin/projects/${comment.project_id}#comments`, 303);
});

// ---------- downloadable assets, link preview image ----------

admin.put('/admin/api/projects/:id/assets', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.json({ error: 'not found' }, 404);
  const form = await c.req.formData();
  const files = [...form.values()].filter((v): v is File => typeof v !== 'string').slice(0, 20);
  for (const file of files) {
    const name = cleanPath(file.name.replace(/[/\\]/g, '_'));
    if (!name || file.size > MAX_ASSET_BYTES) continue;
    await c.env.FILES.put(`${project.id}/_assets/${name}`, file.stream(), { httpMetadata: { contentType: mimeFor(name) } });
  }
  await audit(c.env, c.get('user'), 'uploaded assets', project.id, files.map((f) => f.name).join(', '));
  return c.json({ ok: true });
});

admin.post('/admin/projects/:id/assets/delete', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const name = cleanPath(String((await c.req.formData()).get('name') ?? ''));
  if (name) await c.env.FILES.delete(`${project.id}/_assets/${name}`);
  await audit(c.env, c.get('user'), 'deleted asset', project.id, name ?? '');
  return c.redirect(`/admin/projects/${project.id}#assets`, 303);
});

admin.put('/admin/api/projects/:id/og', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.json({ error: 'not found' }, 404);
  const body = await c.req.arrayBuffer();
  const bytes = new Uint8Array(body.slice(0, 8));
  const png = bytes[0] === 0x89 && bytes[1] === 0x50;
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  if ((!png && !jpg) || body.byteLength > 5e6) return c.json({ error: 'PNG or JPEG under 5 MB' }, 400);
  await c.env.FILES.put(`${project.id}/_og`, body, { httpMetadata: { contentType: png ? 'image/png' : 'image/jpeg' } });
  await c.env.DB.prepare('UPDATE projects SET og_at = ? WHERE id = ?').bind(now(), project.id).run();
  return c.json({ ok: true });
});

// PowerPoint → PDF through an optional Gotenberg service (CONVERTER_URL).
admin.post('/admin/api/convert', async (c) => {
  if (!c.env.CONVERTER_URL) return c.json({ error: 'no-converter' }, 501);
  const form = await c.req.formData();
  const file = form.get('file');
  if (!file || typeof file === 'string' || file.size > 200e6) return c.json({ error: 'bad file' }, 400);
  const out = new FormData();
  out.append('files', file, file.name.replace(/[^\w.-]+/g, '_') || 'slides.pptx');
  const res = await fetch(`${c.env.CONVERTER_URL.replace(/\/$/, '')}/forms/libreoffice/convert`, { method: 'POST', body: out });
  if (!res.ok) return c.json({ error: `converter failed (${res.status})` }, 502);
  return new Response(res.body, { headers: { 'Content-Type': 'application/pdf' } });
});

// ---------- presenter view (decks and PDFs) ----------

admin.get('/admin/projects/:id/present', async (c) => {
  const project = await getProject(c.env, c.req.param('id'));
  if (!project) return c.notFound();
  const version = project.current_version_id
    ? await c.env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(project.current_version_id).first<Version>()
    : null;
  const manifest: Manifest | null = version?.manifest ? JSON.parse(version.manifest) : null;
  if (!version || !manifest || (manifest.kind !== 'deck' && manifest.kind !== 'pdf')) return c.redirect(`/admin/projects/${project.id}`, 303);
  return c.html(ui.presenterPage(c.env, project, version, manifest, await presenterToken(c.env, project.id)));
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
  await c.env.DB.prepare('INSERT INTO versions (id, project_id, n, note, file_count, total_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, project.id, row!.n, String(body.note ?? '').slice(0, 200), count(body.fileCount), count(body.totalBytes), now())
    .run();
  return c.json({ id, n: row!.n, filesPerRequest: FILES_PER_REQUEST });
});

async function getVersion(env: Env, id: string | undefined) {
  return env.DB.prepare('SELECT * FROM versions WHERE id = ?').bind(id ?? '').first<Version>();
}

admin.put('/admin/api/versions/:vid/files', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  if (version.status !== 'uploading') return c.json({ error: 'version is finalized' }, 409);
  const form = await c.req.formData();
  const entries = [...form.entries()].filter((e): e is [string, File] => typeof e[1] !== 'string');
  if (entries.length > FILES_PER_REQUEST) return c.json({ error: 'too many files in one request' }, 413);
  let stored = 0;
  for (const [rawPath, file] of entries) {
    const path = cleanPath(rawPath);
    if (!path) continue;
    await c.env.FILES.put(fileKey(version.project_id, version.id, path), file.stream(), { httpMetadata: { contentType: mimeFor(path) } });
    stored++;
  }
  return c.json({ stored });
});

admin.post('/admin/api/versions/:vid/finalize', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  if (version.status !== 'uploading') return c.json({ error: 'version is finalized' }, 409);
  const m = (await c.req.json<{ manifest: Manifest }>()).manifest;
  if (!m || !Array.isArray(m.tabs) || !Array.isArray(m.screens)) return c.json({ error: 'bad manifest' }, 400);
  const kind = m.kind === 'deck' || m.kind === 'pdf' ? m.kind : 'prototype';
  const size = (v: unknown, fallback: number) => Math.min(Math.max(Number(v) || fallback, 100), 10000);
  const manifest: Manifest = {
    kind,
    source: m.source,
    tabs: m.tabs.slice(0, 200).map((t) => ({ id: String(t.id).slice(0, 80), name: String(t.name).slice(0, 120) })),
    screens: m.screens
      .slice(0, 5000)
      .map((s) => ({ file: cleanPath(String(s.file)) ?? '', title: String(s.title).slice(0, 160), tab: String(s.tab).slice(0, 80), w: Number(s.w) || 1440, h: Number(s.h) || 900 }))
      .filter((s) => s.file),
    entry: m.entry ? cleanPath(String(m.entry)) : null,
  };
  if (kind !== 'prototype') {
    const file = cleanPath(String(m.file ?? ''));
    if (!file) return c.json({ error: 'bad manifest' }, 400);
    Object.assign(manifest, {
      file,
      w: size(m.w, 1920),
      h: size(m.h, 1080),
      slides: (Array.isArray(m.slides) ? m.slides : []).slice(0, 1000).map((sl) => ({
        title: String(sl?.title ?? '').slice(0, 160),
        notes: sl?.notes ? String(sl.notes).slice(0, 10000) : undefined,
      })),
    });
  }
  // A finished upload goes live right away; older versions stay available to roll back to.
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE versions SET status = 'ready', manifest = ? WHERE id = ?").bind(JSON.stringify(manifest), version.id),
    c.env.DB.prepare('UPDATE projects SET current_version_id = ?, updated_at = ? WHERE id = ?').bind(version.id, now(), version.project_id),
  ]);
  await audit(c.env, c.get('user'), 'uploaded version', version.project_id, `v${version.n}`);
  return c.json({ ok: true });
});

admin.post('/admin/api/versions/:vid/activate', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version || version.status !== 'ready') return c.json({ error: 'not found' }, 404);
  await c.env.DB.prepare('UPDATE projects SET current_version_id = ?, updated_at = ? WHERE id = ?').bind(version.id, now(), version.project_id).run();
  await audit(c.env, c.get('user'), 'made version live', version.project_id, `v${version.n}`);
  return c.json({ ok: true });
});

admin.delete('/admin/api/versions/:vid', async (c) => {
  const version = await getVersion(c.env, c.req.param('vid'));
  if (!version) return c.json({ error: 'not found' }, 404);
  const project = await getProject(c.env, version.project_id);
  if (project?.current_version_id === version.id) return c.json({ error: 'This version is live. Activate another one first.' }, 409);
  await deletePrefix(c.env.FILES, `${version.project_id}/${version.id}/`);
  await c.env.DB.prepare('DELETE FROM versions WHERE id = ?').bind(version.id).run();
  await audit(c.env, c.get('user'), 'deleted version', version.project_id, `v${version.n}`);
  return c.json({ ok: true });
});

// ---------- clients and their portals ----------

admin.get('/admin/clients', async (c) => {
  const [{ results: projects }, { results: portals }] = await Promise.all([
    c.env.DB.prepare("SELECT client, COUNT(*) AS n FROM projects WHERE client != '' GROUP BY client ORDER BY client").all<{ client: string; n: number }>(),
    c.env.DB.prepare('SELECT * FROM portals').all<ui.PortalRow>(),
  ]);
  return c.html(ui.clientsPage(c.env, c.get('user'), projects, portals, c.req.query('ok')));
});

admin.post('/admin/clients/:slug', async (c) => {
  const slug = c.req.param('slug');
  if (!SLUG_RE.test(slug)) return c.notFound();
  const form = await c.req.formData();
  const client = String(form.get('client') ?? '').trim().slice(0, 120);
  const existing = await c.env.DB.prepare('SELECT * FROM portals WHERE slug = ?').bind(slug).first<ui.PortalRow>();
  const password = String(form.get('password') ?? '');
  let hash = existing?.password_hash ?? null;
  if (form.get('remove_password') === '1') hash = null;
  else if (password) hash = await hashPassword(password);
  const enabled = form.get('enabled') === '1' ? 1 : 0;
  await c.env.DB.prepare(
    'INSERT INTO portals (slug, client, password_hash, enabled, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(slug) DO UPDATE SET client = excluded.client, password_hash = excluded.password_hash, enabled = excluded.enabled',
  )
    .bind(slug, client, hash, enabled, now())
    .run();
  await audit(c.env, c.get('user'), enabled ? 'updated client portal' : 'disabled client portal', null, client);
  return c.redirect('/admin/clients?ok=1', 303);
});

// ---------- team ----------

admin.get('/admin/team', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, email, name, role, created_at, last_login_at FROM users ORDER BY created_at').all<ui.UserRow>();
  return c.html(ui.teamPage(c.env, c.get('user'), results, c.req.query('ok'), c.req.query('e')));
});

admin.post('/admin/team', async (c) => {
  const form = await c.req.formData();
  const email = String(form.get('email') ?? '').trim().toLowerCase();
  const name = String(form.get('name') ?? '').trim().slice(0, 80);
  const role = String(form.get('role') ?? 'editor') as Role;
  const password = String(form.get('password') ?? '');
  if (!validEmail(email) || !ROLES.includes(role)) return c.redirect('/admin/team?e=invalid', 303);
  if (password.length < 10) return c.redirect('/admin/team?e=short', 303);
  const taken = await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  if (taken) return c.redirect('/admin/team?e=taken', 303);
  await c.env.DB.prepare('INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(newId(), email, name, role, await hashPassword(password), now())
    .run();
  await audit(c.env, c.get('user'), 'added team member', null, `${email} (${role})`);
  return c.redirect('/admin/team?ok=added', 303);
});

admin.post('/admin/team/:uid', async (c) => {
  const target = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.req.param('uid')).first<ui.UserRow>();
  if (!target) return c.notFound();
  const form = await c.req.formData();
  if (form.get('delete') === '1') {
    await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(target.id).run();
    await audit(c.env, c.get('user'), 'removed team member', null, target.email);
    return c.redirect('/admin/team?ok=removed', 303);
  }
  const role = String(form.get('role') ?? target.role) as Role;
  const password = String(form.get('password') ?? '');
  if (!ROLES.includes(role)) return c.redirect('/admin/team?e=invalid', 303);
  if (password && password.length < 10) return c.redirect('/admin/team?e=short', 303);
  if (password) await c.env.DB.prepare('UPDATE users SET role = ?, password_hash = ? WHERE id = ?').bind(role, await hashPassword(password), target.id).run();
  else await c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, target.id).run();
  await audit(c.env, c.get('user'), 'updated team member', null, `${target.email} → ${role}${password ? ', new password' : ''}`);
  return c.redirect('/admin/team?ok=saved', 303);
});

admin.get('/admin/activity', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT a.*, p.title AS project_title FROM audit_log a LEFT JOIN projects p ON p.id = a.project_id ORDER BY a.at DESC LIMIT 300',
  ).all<ui.AuditRow>();
  return c.html(ui.activityPage(c.env, c.get('user'), results));
});
