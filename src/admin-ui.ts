import { type User, ROLES, actorName, can } from './auth';
import { type Key, type T, clientStrings, langOf, translator } from './i18n';
import { type Env, type Manifest, type Project, type Version, esc, jsonForScript, parsePalette, slugify, withSlugs } from './lib';

// ---------- row types (from the queries in admin.ts) ----------

export type ProjectRow = Project & {
  current_n: number | null;
  current_manifest: string | null;
  version_count: number;
  visit_count: number;
  open_comments: number;
  approval: string | null;
};
export type LinkRow = { id: string; token: string; label: string; require_email: number; expires_at: number | null; revoked: number; created_at: number; visits: number; last_seen: number | null };
export type CommentRow = {
  id: string;
  project_id: string;
  version_n: number;
  item: string;
  x: number | null;
  y: number | null;
  parent_id: string | null;
  author_name: string;
  author_email: string;
  is_team: number;
  body: string;
  resolved: number;
  created_at: number;
};
export type ApprovalRow = { id: string; version_n: number; status: string; name: string; email: string; note: string; created_at: number };
export type Summary = { visits: number; visitors: number; ms: number; last: number | null };
export type VisitRow = { id: string; version_n: number; email: string | null; link_label: string | null; device: string; country: string; started_at: number; total_ms: number; items: number };
export type ItemRow = { item: string; ms: number; views: number; visits: number };
export type PortalRow = { slug: string; client: string; password_hash: string | null; enabled: number; created_at: number };
export type UserRow = { id: string; email: string; name: string; role: string; created_at: number; last_login_at: number | null };
export type AuditRow = { id: number; at: number; actor: string; action: string; project_id: string | null; project_title: string | null; detail: string };

// ---------- helpers ----------

function ui(env: Env) {
  const lang = langOf(env);
  const tz = env.TIMEZONE || 'UTC';
  const locale = lang === 'id' ? 'id-ID' : 'en-GB';
  return {
    lang,
    t: translator(lang),
    date: (t: number | null) =>
      t ? new Date(t * 1000).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: tz }) : '—',
  };
}

const fmtBytes = (b: number) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const fmtDuration = (ms: number) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
};
const publicBase = (env: Env) => env.PUBLIC_ORIGIN.replace(/\/$/, '');
const ERRORS: Record<string, Key> = { invalid: 'errInvalid', slug: 'errSlug', short: 'errShortPassword', taken: 'errEmailTaken', owner: 'errOwnerAccount' };

function kindLabel(t: T, m: Manifest | null) {
  if (!m) return t('kindEmpty');
  if (m.kind === 'deck') return t('slideStats', { n: m.slides?.length ?? 0 });
  if (m.kind === 'pdf') return t('pdfStats');
  return t('versionStats', { tabs: m.tabs.length, screens: m.screens.length });
}

/** Viewer URL and title for an analytics or comment item (screen file, or slide/page number). */
function itemInfo(env: Env, t: T, p: Project, m: Manifest | null, item: string) {
  const base = `${publicBase(env)}/p/${p.slug}`;
  if (m && (m.kind === 'deck' || m.kind === 'pdf')) {
    const n = Number(item) || 1;
    return { title: m.slides?.[n - 1]?.title || t(m.kind === 'deck' ? 'slideN' : 'pageN', { n }), url: `${base}/${n}?notrack=1` };
  }
  if (m) {
    const s = withSlugs(m);
    const screen = s.screens.find((x) => x.file === item);
    const tab = screen && s.tabs.find((x) => x.id === screen.tab);
    if (screen && tab) return { title: s.tabs.length > 1 ? `${tab.name} › ${screen.title}` : screen.title, url: `${base}/${tab.slug}/${screen.slug}?notrack=1` };
  }
  return { title: item, url: `${base}?notrack=1` };
}

function layout(env: Env, user: User | null, title: string, body: string, opts: { bare?: boolean; active?: string } = {}) {
  const { lang, t } = ui(env);
  const nav = user
    ? [
        ['/admin', t('prototypes'), 'projects'],
        ['/admin/clients', t('clients'), 'clients'],
        ...(can(user, 'admin')
          ? [
              ['/admin/team', t('team'), 'team'],
              ['/admin/activity', t('activity'), 'activity'],
            ]
          : []),
      ]
        .map(([href, label, key]) => `<a href="${href}"${opts.active === key ? ' class="on"' : ''}>${esc(label)}</a>`)
        .join('')
    : '';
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
  opts.bare || !user
    ? ''
    : `<header class="top">
  <a class="brand" href="/admin">${env.BRAND_LOGO_URL ? `<img src="${esc(env.BRAND_LOGO_URL)}" alt="">` : '<span class="dot"></span>'}${esc(env.BRAND_NAME)}</a>
  <nav class="mainnav">${nav}</nav>
  <div class="me"><a href="/admin/account">${esc(actorName(user))}</a> <span class="role">${esc(t(`role_${user.role}` as Key))}</span>
    <form method="post" action="/admin/logout"><button class="link">${t('signOut')}</button></form></div>
</header>`
}
<main>${body}</main>
</body>
</html>`;
}

const errorBox = (t: T, e?: string) => (e ? `<p class="error">${esc(t(ERRORS[e] ?? 'errGeneric'))}</p>` : '');

// ---------- sign in, account ----------

export function loginPage(env: Env, error: boolean) {
  const { t } = ui(env);
  return layout(
    env,
    null,
    t('signIn'),
    `<form class="card login" method="post" action="/admin/login">
  <h1>${esc(env.BRAND_NAME)}</h1>
  <p class="muted">${t('signInText')}</p>
  ${error ? `<p class="error">${t('wrongPassword')}</p>` : ''}
  <label><span>${t('email')} <span class="muted small">${t('emailOwnerHint')}</span></span><input type="email" name="email" autocomplete="username"></label>
  <label>${t('password')}<input type="password" name="password" required autocomplete="current-password"></label>
  <button class="primary">${t('signIn')}</button>
</form>`,
    { bare: true },
  );
}

export function forbiddenPage(env: Env, user: User) {
  const { t } = ui(env);
  return layout(env, user, t('forbidden'), `<div class="card"><h1>${t('forbidden')}</h1><p class="muted">${t('forbiddenText')}</p><a class="btn" href="/admin">${t('backToAll')}</a></div>`);
}

export function accountPage(env: Env, user: User, ok?: string, error?: string) {
  const { t } = ui(env);
  const owner = user.id === 'owner';
  return layout(
    env,
    user,
    t('account'),
    `<div class="head"><h1>${t('account')}</h1></div>
${errorBox(t, error)}${ok ? `<p class="ok">${t('saved')}</p>` : ''}
${
  owner
    ? `<div class="card"><p>${t('ownerAccountText')}</p></div>`
    : `<form class="card" method="post" action="/admin/account">
  <div class="grid">
    <label>${t('email')}<input value="${esc(user.email)}" disabled></label>
    <label>${t('name')}<input name="name" value="${esc(user.name)}"></label>
    <label><span>${t('newPassword')} <span class="muted small">${t('keepPassword')}</span></span><input name="password" type="password" autocomplete="new-password" minlength="10"></label>
  </div>
  <button class="primary">${t('save')}</button>
</form>`
}`,
  );
}

// ---------- projects list ----------

export function listPage(env: Env, user: User, projects: ProjectRow[], error?: string) {
  const { t, date } = ui(env);
  const rows = projects
    .map((p) => {
      const m: Manifest | null = p.current_manifest ? JSON.parse(p.current_manifest) : null;
      return `<tr>
  <td><a href="/admin/projects/${p.id}"><strong>${esc(p.title)}</strong></a><div class="muted small">${esc(p.client)} · ${esc(kindLabel(t, m))}</div></td>
  <td>${p.current_n ? `v${p.current_n}` : `<span class="muted">${t('noneYet')}</span>`} ${p.approval ? `<span class="badge ${p.approval === 'approved' ? 'okb' : 'warn'}">${t(p.approval === 'approved' ? 'approved' : 'changesRequested')}</span>` : ''}</td>
  <td class="num">${p.visit_count || '<span class="muted">0</span>'}</td>
  <td class="num">${p.open_comments ? `<span class="badge">${p.open_comments}</span>` : '<span class="muted">0</span>'}</td>
  <td>${p.password_hash ? t('passwordProtected') : p.links_only ? t('linksOnly') : t('public')}</td>
  <td class="muted small">${date(p.updated_at)}</td>
</tr>`;
    })
    .join('');
  return layout(
    env,
    user,
    t('prototypes'),
    `<div class="head"><h1>${t('prototypes')}</h1></div>
${errorBox(t, error)}
${
  can(user, 'editor')
    ? `<form class="card inline" method="post" action="/admin/projects">
  <label>${t('title')}<input name="title" required placeholder="Acme Redesign"></label>
  <label>${t('client')}<input name="client" placeholder="Acme Inc."></label>
  <label><span>${t('link')} <span class="muted small">${t('optional')}</span></span><input name="slug" placeholder="acme-redesign" pattern="[a-z0-9-]*"></label>
  <button class="primary">${t('createPrototype')}</button>
</form>`
    : ''
}
${
  projects.length
    ? `<table class="list"><thead><tr><th>${t('colPrototype')}</th><th>${t('colLive')}</th><th class="num">${t('colVisits')}</th><th class="num">${t('colComments')}</th><th>${t('colAccess')}</th><th>${t('colUpdated')}</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p class="muted empty">${t('emptyList')}</p>`
}`,
    { active: 'projects' },
  );
}

// ---------- project page ----------

type ProjectData = {
  versions: Version[];
  links: LinkRow[];
  comments: CommentRow[];
  approvals: ApprovalRow[];
  summary: Summary;
  visits: VisitRow[];
  items: ItemRow[];
  assets: { name: string; size: number }[];
  error?: string;
  ok?: string;
};

export function projectPage(env: Env, user: User, p: Project, d: ProjectData) {
  const { lang, t, date } = ui(env);
  const edit = can(user, 'editor');
  const base = publicBase(env);
  const link = `${base}/p/${p.slug}`;
  const current = d.versions.find((v) => v.id === p.current_version_id);
  const manifest: Manifest | null = current?.manifest ? JSON.parse(current.manifest) : null;
  const slugged = manifest ? withSlugs(manifest) : null;
  const isPrototype = !manifest?.kind || manifest.kind === 'prototype';
  const isSlides = manifest?.kind === 'deck' || manifest?.kind === 'pdf';
  const info = (item: string) => itemInfo(env, t, p, manifest, item);
  const latestApproval = (n: number) => d.approvals.find((a) => a.version_n === n);
  const approvalBadge = (n: number) => {
    const a = latestApproval(n);
    return a ? `<span class="badge ${a.status === 'approved' ? 'okb' : 'warn'}" title="${esc(`${a.name} · ${date(a.created_at)}`)}">${t(a.status === 'approved' ? 'approved' : 'changesRequested')}</span>` : '';
  };

  // share links
  const linkRows = d.links
    .map((l) => {
      const url = `${base}/s/${l.token}`;
      const expired = l.expires_at !== null && l.expires_at < Date.now() / 1000;
      const state = l.revoked ? t('revoked') : expired ? t('expired') : l.expires_at ? t('expiresOn', { date: date(l.expires_at) }) : t('noExpiry');
      return `<tr${l.revoked || expired ? ' class="dim"' : ''}>
  <td><strong>${esc(l.label || t('untitledLink'))}</strong><div class="muted small">${l.require_email ? t('emailRequired') : ''}</div></td>
  <td><code class="copyable" data-copy="${esc(url)}" title="${esc(t('copyLink'))}">/s/${esc(l.token.slice(0, 8))}…</code></td>
  <td class="muted small">${esc(state)}</td>
  <td class="num">${l.visits}</td>
  <td class="muted small">${date(l.last_seen)}</td>
  <td class="actions">${!l.revoked ? `<button class="btn small" data-copy="${esc(url)}">${t('copyLink')}</button>` : ''}${edit && !l.revoked ? `<form method="post" action="/admin/links/${l.id}/revoke" data-confirm="${esc(t('confirmRevoke'))}"><button class="btn small danger">${t('revoke')}</button></form>` : ''}</td>
</tr>`;
    })
    .join('');

  // versions
  const versionRows = d.versions
    .map((v) => {
      const m: Manifest | null = v.manifest ? JSON.parse(v.manifest) : null;
      const live = v.id === p.current_version_id;
      return `<tr data-version="${v.id}">
  <td><strong>v${v.n}</strong> ${live ? `<span class="badge">${t('live')}</span>` : ''}${v.status !== 'ready' ? `<span class="badge warn">${t('unfinished')}</span>` : ''} ${approvalBadge(v.n)}</td>
  <td>${esc(v.note) || '<span class="muted">—</span>'}</td>
  <td class="muted small">${m ? `${esc(kindLabel(t, m))} · ` : ''}${t('files', { n: v.file_count })} · ${fmtBytes(v.total_bytes)}</td>
  <td class="muted small">${date(v.created_at)}</td>
  <td class="actions">
    ${v.status === 'ready' ? `<a class="btn small" target="_blank" rel="noopener" href="${esc(link)}?v=${v.n}&notrack=1">${t('view')}</a>` : ''}
    ${v.status === 'ready' && current && v.n !== current.n ? `<a class="btn small" target="_blank" rel="noopener" href="${esc(link)}/compare?a=${v.n}&b=${current.n}">${t('compare')}</a>` : ''}
    ${edit && v.status === 'ready' && !live ? `<button class="btn small" data-activate="${v.id}">${t('makeLive')}</button>` : ''}
    ${edit && !live ? `<button class="btn small danger" data-delete="${v.id}">${t('delete')}</button>` : ''}
  </td>
</tr>`;
    })
    .join('');

  // analytics
  const maxMs = Math.max(1, ...d.items.map((i) => i.ms));
  const itemRows = d.items
    .map((i) => {
      const { title, url } = info(i.item);
      return `<tr><td><a href="${esc(url)}" target="_blank" rel="noopener">${esc(title)}</a></td>
  <td class="barcell"><span class="hbar" style="width:${Math.round((i.ms / maxMs) * 100)}%"></span></td>
  <td class="num">${fmtDuration(i.ms / Math.max(1, i.visits))}</td><td class="num">${i.visits}</td></tr>`;
    })
    .join('');
  const visitRows = d.visits
    .map(
      (v) => `<tr><td class="muted small">${date(v.started_at)}</td>
  <td>${v.email ? esc(v.email) : v.link_label ? esc(v.link_label) : `<span class="muted">${t('anonymous')}</span>`}${v.email && v.link_label ? `<div class="muted small">${esc(v.link_label)}</div>` : ''}</td>
  <td class="muted small">${esc(v.device)}${v.country ? ` · ${esc(v.country)}` : ''}</td>
  <td class="num">${fmtDuration(v.total_ms)}</td><td class="num">${v.items}</td><td class="muted small">v${v.version_n}</td></tr>`,
    )
    .join('');

  // comments
  const roots = d.comments.filter((c) => !c.parent_id).sort((a, b) => a.resolved - b.resolved || b.created_at - a.created_at);
  const replies = (id: string) => d.comments.filter((c) => c.parent_id === id);
  const commentBlock = (c: CommentRow) => {
    const { title, url } = info(c.item);
    return `<article class="thread${c.resolved ? ' resolved' : ''}">
  <div class="thead"><a href="${esc(url)}" target="_blank" rel="noopener">${esc(title)}</a> <span class="muted small">· v${c.version_n}</span>${c.resolved ? ` <span class="badge okb">${t('resolved')}</span>` : ''}</div>
  ${[c, ...replies(c.id)]
    .map(
      (m) => `<div class="msg${m.is_team ? ' team' : ''}"><div class="who"><strong>${esc(m.author_name)}</strong>${m.author_email ? ` <span class="muted small">${esc(m.author_email)}</span>` : ''} <span class="muted small">· ${date(m.created_at)}</span></div><p>${esc(m.body)}</p></div>`,
    )
    .join('')}
  <div class="tactions">
    <form method="post" action="/admin/comments/${c.id}/reply" class="reply"><input name="body" placeholder="${esc(t('replyPlaceholder'))}" required maxlength="4000"><button class="btn small">${t('reply')}</button></form>
    <form method="post" action="/admin/comments/${c.id}/resolve"><input type="hidden" name="resolved" value="${c.resolved ? 0 : 1}"><button class="btn small">${t(c.resolved ? 'reopen' : 'resolve')}</button></form>
  </div>
</article>`;
  };
  const approvalRows = d.approvals
    .map(
      (a) => `<tr><td><span class="badge ${a.status === 'approved' ? 'okb' : 'warn'}">${t(a.status === 'approved' ? 'approved' : 'changesRequested')}</span></td><td>v${a.version_n}</td>
  <td><strong>${esc(a.name)}</strong>${a.email ? `<div class="muted small">${esc(a.email)}</div>` : ''}</td><td>${esc(a.note) || '<span class="muted">—</span>'}</td><td class="muted small">${date(a.created_at)}</td></tr>`,
    )
    .join('');

  const palette = parsePalette(p.palette || '[]');
  const embed = `<iframe src="${link}?embed=1" width="1280" height="800" style="border:0;max-width:100%" allow="fullscreen" title="${esc(p.title)}"></iframe>`;
  const entryOptions = slugged
    ? slugged.screens
        .map((s) => `<option value="${esc(s.file)}"${s.file === p.entry_file ? ' selected' : ''}>${esc(slugged.tabs.find((x) => x.id === s.tab)?.name ?? s.tab)} › ${esc(s.title)}</option>`)
        .join('')
    : '';
  const ogStale = !p.og_at || p.og_at < p.updated_at;
  const check = (name: string, on: number | boolean, label: string, hint = '') =>
    `<label class="check"><input type="checkbox" name="${name}" value="1"${on ? ' checked' : ''}${edit ? '' : ' disabled'}> <span>${label}${hint ? `<span class="muted small"> ${hint}</span>` : ''}</span></label>`;

  return layout(
    env,
    user,
    p.title,
    `<div class="head">
  <div><a class="muted small" href="/admin">${t('backToAll')}</a><h1>${esc(p.title)}</h1><div class="muted">${esc(p.client)}${manifest ? ` · ${esc(kindLabel(t, manifest))}` : ''} ${current ? approvalBadge(current.n) : ''}</div></div>
  <div class="headactions">
    ${current ? `<a class="btn" href="${esc(link)}?notrack=1" target="_blank" rel="noopener">${t('open')}</a>` : ''}
    ${isSlides ? `<a class="btn primary-ghost" href="/admin/projects/${p.id}/present" target="_blank" rel="noopener">${t('present')}</a>` : ''}
  </div>
</div>
${errorBox(t, d.error)}${d.ok ? `<p class="ok">${t('saved')}</p>` : ''}
<nav class="subnav"><a href="#share">${t('secShare')}</a>${edit ? `<a href="#upload">${t('uploadTitle')}</a>` : ''}<a href="#versions">${t('versions')}</a><a href="#analytics">${t('secAnalytics')}</a><a href="#comments">${t('secComments')}${roots.filter((c) => !c.resolved).length ? ` <span class="badge">${roots.filter((c) => !c.resolved).length}</span>` : ''}</a><a href="#assets">${t('secAssets')}</a><a href="#embed">${t('secEmbed')}</a><a href="#settings">${t('settings')}</a></nav>

<section class="card share" id="share">
  <div class="sharemain">
    <div class="ogwrap">${p.og_at ? `<img class="og" src="${base}/og/${esc(p.slug)}.png?t=${p.og_at}" alt="">` : `<div class="og empty">${t('noPreview')}</div>`}</div>
    <div>
      <div class="muted small">${t('clientLink')} · ${p.password_hash ? t('passwordProtected') : p.links_only ? t('linksOnly') : t('public')}</div>
      <a class="share-link" href="${esc(link)}?notrack=1" target="_blank" rel="noopener">${esc(link)}</a>
      <div class="row"><button class="btn" data-copy="${esc(link)}">${t('copyLink')}</button>${edit ? `<button class="btn" id="ogRegen">${t('regenPreview')}</button><label class="btn filebtn">${t('customPreview')}<input type="file" id="ogFile" accept="image/png,image/jpeg" hidden></label>` : ''}</div>
      <p class="muted small">${t('previewHint')}</p>
    </div>
  </div>
  <h3 id="links">${t('shareLinks')}</h3>
  <p class="muted small">${t('shareLinksText')}</p>
  ${d.links.length ? `<table class="list"><thead><tr><th>${t('recipient')}</th><th>${t('link')}</th><th>${t('validity')}</th><th class="num">${t('colVisits')}</th><th>${t('lastSeen')}</th><th></th></tr></thead><tbody>${linkRows}</tbody></table>` : ''}
  ${
    edit
      ? `<form class="inline linkform" method="post" action="/admin/projects/${p.id}/links">
    <label>${t('recipient')}<input name="label" placeholder="${esc(t('recipientPlaceholder'))}" maxlength="80"></label>
    <label>${t('validity')}<select name="expires_days"><option value="0">${t('noExpiry')}</option><option value="7">${t('days', { n: 7 })}</option><option value="30">${t('days', { n: 30 })}</option><option value="90">${t('days', { n: 90 })}</option></select></label>
    <label class="check"><input type="checkbox" name="require_email" value="1"> ${t('requireEmail')}</label>
    <button class="primary">${t('createLink')}</button>
  </form>`
      : ''
  }
</section>

${
  edit
    ? `<section class="card" id="upload">
  <h2>${t('uploadTitle')}</h2>
  <p class="muted">${t('uploadText')}</p>
  <div id="drop" class="drop" tabindex="0">
    <input type="file" id="zip" accept=".zip,.html,.htm,.pdf,.pptx,.ppt,.key,.odp,application/zip,text/html,application/pdf" hidden>
    <strong>${t('dropZip')}</strong> ${t('or')} <button type="button" class="link" id="pick">${t('chooseFile')}</button>
  </div>
  <label class="note"><span>${t('versionNote')} <span class="muted small">${t('optional')}</span></span><input id="note" placeholder="${esc(t('versionNotePlaceholder'))}"></label>
  <div id="progress" hidden><div class="bar"><span></span></div><div class="muted small" id="status"></div></div>
</section>`
    : ''
}

<section class="card" id="versions">
  <h2>${t('versions')}</h2>
  ${d.versions.length ? `<table class="list"><tbody>${versionRows}</tbody></table>` : `<p class="muted">${t('noVersions')}</p>`}
</section>

<section class="card" id="analytics">
  <h2>${t('secAnalytics')}</h2>
  <div class="stats">
    <div><b>${d.summary.visits}</b><span>${t('colVisits')}</span></div>
    <div><b>${d.summary.visitors}</b><span>${t('visitors')}</span></div>
    <div><b>${fmtDuration(d.summary.ms)}</b><span>${t('totalTime')}</span></div>
    <div><b>${d.summary.last ? date(d.summary.last) : '—'}</b><span>${t('lastSeen')}</span></div>
  </div>
  ${
    d.items.length
      ? `<h3>${t(isSlides ? 'timePerSlide' : 'timePerScreen')} <span class="muted small">(v${current?.n})</span></h3>
  <table class="list items"><thead><tr><th>${t(isSlides ? 'slide' : 'screen')}</th><th></th><th class="num">${t('avgTime')}</th><th class="num">${t('colVisits')}</th></tr></thead><tbody>${itemRows}</tbody></table>`
      : ''
  }
  ${
    d.visits.length
      ? `<h3>${t('recentVisits')}</h3><table class="list"><thead><tr><th>${t('when')}</th><th>${t('who')}</th><th>${t('device')}</th><th class="num">${t('duration')}</th><th class="num">${t(isSlides ? 'slidesSeen' : 'screensSeen')}</th><th></th></tr></thead><tbody>${visitRows}</tbody></table>`
      : `<p class="muted">${t('noVisits')}</p>`
  }
</section>

<section class="card" id="comments">
  <h2>${t('secComments')}</h2>
  ${d.approvals.length ? `<h3>${t('approvals')}</h3><table class="list"><tbody>${approvalRows}</tbody></table>` : ''}
  ${roots.length ? roots.map(commentBlock).join('') : `<p class="muted">${t(p.allow_comments ? 'noComments' : 'commentsOff')}</p>`}
</section>

<section class="card" id="assets">
  <h2>${t('secAssets')}</h2>
  <p class="muted">${t('assetsText')}</p>
  ${
    d.assets.length
      ? `<table class="list"><tbody>${d.assets
          .map(
            (a) => `<tr><td><a href="${base}/p/${esc(p.slug)}/assets/${encodeURIComponent(a.name)}" target="_blank" rel="noopener">${esc(a.name)}</a></td><td class="muted small">${fmtBytes(a.size)}</td>
  <td class="actions">${edit ? `<form method="post" action="/admin/projects/${p.id}/assets/delete" data-confirm="${esc(t('confirmDeleteAsset'))}"><input type="hidden" name="name" value="${esc(a.name)}"><button class="btn small danger">${t('delete')}</button></form>` : ''}</td></tr>`,
          )
          .join('')}</tbody></table>`
      : ''
  }
  ${edit ? `<div class="drop small" id="assetDrop" tabindex="0"><input type="file" id="assetFiles" multiple hidden><strong>${t('dropAssets')}</strong> ${t('or')} <button type="button" class="link" id="assetPick">${t('chooseFile')}</button></div><div class="muted small" id="assetStatus"></div>` : ''}
  ${palette.length ? `<div class="swatches">${palette.map((s) => `<span class="sw" style="--c:${esc(s.hex)}"><i></i>${esc(s.name)} <code>${esc(s.hex)}</code></span>`).join('')}</div>` : ''}
</section>

<section class="card" id="embed">
  <h2>${t('secEmbed')}</h2>
  <p class="muted">${t('embedText')}</p>
  <div class="codebox"><code>${esc(embed)}</code><button class="btn small" data-copy="${esc(embed)}">${t('copy')}</button></div>
  ${isSlides ? `<p><a class="btn" href="/admin/projects/${p.id}/present" target="_blank" rel="noopener">${t('present')}</a> <span class="muted small">${t('presentText')}</span></p>` : ''}
</section>

<form class="card" id="settings" method="post" action="/admin/projects/${p.id}/settings">
  <h2>${t('settings')}</h2>
  <fieldset${edit ? '' : ' disabled'}>
  <div class="grid">
    <label>${t('title')}<input name="title" value="${esc(p.title)}" required></label>
    <label>${t('client')}<input name="client" value="${esc(p.client)}"></label>
    <label>${t('link')}<input name="slug" value="${esc(p.slug)}" pattern="[a-z0-9-]+" required></label>
    ${
      isPrototype
        ? `<label>${t('firstScreen')}<select name="entry_file"><option value="">${t('firstScreenAuto')}</option>${entryOptions}</select></label>`
        : `<input type="hidden" name="entry_file" value="${esc(p.entry_file ?? '')}">`
    }
    <label><span>${p.password_hash ? t('changePassword') : t('password')} <span class="muted small">${p.password_hash ? t('keepPassword') : t('noPasswordHint')}</span></span>
      <input name="password" type="text" autocomplete="off" placeholder="${p.password_hash ? '••••••' : esc(t('noPassword'))}"></label>
    <label><span>${t('watermark')} <span class="muted small">${t('watermarkHint')}</span></span><input name="watermark" value="${esc(p.watermark)}" maxlength="120" placeholder="${esc(t('watermarkPlaceholder'))}"></label>
  </div>
  <div class="checks">
    ${p.password_hash ? check('remove_password', 0, t('removePassword')) : ''}
    ${check('links_only', p.links_only, t('linksOnlyLabel'), t('linksOnlyHint'))}
    ${check('allow_comments', p.allow_comments, t('allowComments'))}
    ${isSlides ? check('allow_download', p.allow_download, t('allowDownload')) : ''}
    ${manifest?.kind === 'deck' ? check('show_notes', p.show_notes, t('showNotes')) : ''}
  </div>
  <label class="palette"><span>${t('palette')} <span class="muted small">${t('paletteHint')}</span></span>
    <textarea name="palette" rows="4" placeholder="Primary #E8590C&#10;Ink #18181B">${esc(palette.map((s) => `${s.name} ${s.hex}`).join('\n'))}</textarea></label>
  ${edit ? `<button class="primary">${t('save')}</button>` : ''}
  </fieldset>
</form>

${
  can(user, 'admin')
    ? `<form class="danger-zone" method="post" action="/admin/projects/${p.id}/delete" data-confirm="${esc(t('confirmDeletePrototype'))}"><button class="btn danger">${t('deletePrototype')}</button></form>`
    : ''
}

<script>window.PROJECT = ${jsonForScript({
      id: p.id,
      edit,
      og: edit && current ? { stale: ogStale, title: p.title, client: p.client, kind: kindLabel(t, manifest), brand: env.BRAND_NAME, color: env.BRAND_COLOR } : null,
    })}; window.T = ${jsonForScript(clientStrings(lang, 'a.'))};</script>
<script type="module" src="/admin/app.js"></script>`,
    { active: 'projects' },
  );
}

// ---------- clients ----------

export function clientsPage(env: Env, user: User, clients: { client: string; n: number }[], portals: PortalRow[], ok?: string) {
  const { t } = ui(env);
  const base = publicBase(env);
  const rows = clients
    .map(({ client, n }) => {
      const slug = slugify(client);
      const portal = portals.find((x) => x.slug === slug);
      const url = `${base}/c/${slug}`;
      return `<form class="card client" method="post" action="/admin/clients/${esc(slug)}">
  <input type="hidden" name="client" value="${esc(client)}">
  <div class="chead"><div><h3>${esc(client)}</h3><span class="muted small">${t('projectsCount', { n })}</span></div>
    ${portal?.enabled ? `<div><a class="share-link small" href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a> <button type="button" class="btn small" data-copy="${esc(url)}">${t('copyLink')}</button></div>` : ''}</div>
  <fieldset${can(user, 'editor') ? '' : ' disabled'}><div class="grid">
    <label class="check"><input type="checkbox" name="enabled" value="1"${portal?.enabled ? ' checked' : ''}> ${t('portalEnabled')}</label>
    <label><span>${portal?.password_hash ? t('changePassword') : t('password')} <span class="muted small">${portal?.password_hash ? t('keepPassword') : t('noPasswordHint')}</span></span><input name="password" type="text" autocomplete="off"></label>
    ${portal?.password_hash ? `<label class="check"><input type="checkbox" name="remove_password" value="1"> ${t('removePassword')}</label>` : ''}
  </div>${can(user, 'editor') ? `<button class="btn">${t('save')}</button>` : ''}</fieldset>
</form>`;
    })
    .join('');
  return layout(
    env,
    user,
    t('clients'),
    `<div class="head"><h1>${t('clients')}</h1></div>${ok ? `<p class="ok">${t('saved')}</p>` : ''}
<p class="muted">${t('clientsText')}</p>
${rows || `<p class="muted empty">${t('noClients')}</p>`}`,
    { active: 'clients' },
  );
}

// ---------- team ----------

export function teamPage(env: Env, user: User, users: UserRow[], ok?: string, error?: string) {
  const { t, date } = ui(env);
  const roleSelect = (name: string, value: string) =>
    `<select name="${name}">${ROLES.map((r) => `<option value="${r}"${r === value ? ' selected' : ''}>${esc(t(`role_${r}` as Key))}</option>`).join('')}</select>`;
  const rows = users
    .map(
      (u) => `<tr><td><strong>${esc(u.name || u.email)}</strong><div class="muted small">${esc(u.email)}</div></td>
  <td colspan="2"><form class="inline tight" method="post" action="/admin/team/${u.id}">${roleSelect('role', u.role)}<input name="password" type="password" placeholder="${esc(t('newPassword'))}" minlength="10" autocomplete="new-password"><button class="btn small">${t('save')}</button></form></td>
  <td class="muted small">${date(u.last_login_at)}</td>
  <td class="actions"><form method="post" action="/admin/team/${u.id}" data-confirm="${esc(t('confirmRemoveMember'))}"><input type="hidden" name="delete" value="1"><button class="btn small danger">${t('remove')}</button></form></td></tr>`,
    )
    .join('');
  return layout(
    env,
    user,
    t('team'),
    `<div class="head"><h1>${t('team')}</h1></div>
${errorBox(t, error)}${ok ? `<p class="ok">${t('saved')}</p>` : ''}
<div class="card"><p class="muted">${t('rolesText')}</p></div>
<form class="card inline" method="post" action="/admin/team">
  <label>${t('name')}<input name="name" maxlength="80"></label>
  <label>${t('email')}<input name="email" type="email" required></label>
  <label>${t('role')}${roleSelect('role', 'editor')}</label>
  <label><span>${t('password')} <span class="muted small">${t('min10')}</span></span><input name="password" type="password" minlength="10" required autocomplete="new-password"></label>
  <button class="primary">${t('addMember')}</button>
</form>
${users.length ? `<table class="list"><thead><tr><th>${t('name')}</th><th colspan="2">${t('role')}</th><th>${t('lastLogin')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="muted empty">${t('noMembers')}</p>`}`,
    { active: 'team' },
  );
}

export function activityPage(env: Env, user: User, rows: AuditRow[]) {
  const { t, date } = ui(env);
  return layout(
    env,
    user,
    t('activity'),
    `<div class="head"><h1>${t('activity')}</h1></div>
${
  rows.length
    ? `<table class="list"><thead><tr><th>${t('when')}</th><th>${t('who')}</th><th>${t('action')}</th><th>${t('colPrototype')}</th></tr></thead><tbody>${rows
        .map(
          (r) => `<tr><td class="muted small">${date(r.at)}</td><td>${esc(r.actor)}</td><td>${esc(r.action)}${r.detail ? `<div class="muted small">${esc(r.detail)}</div>` : ''}</td>
  <td>${r.project_id && r.project_title ? `<a href="/admin/projects/${r.project_id}">${esc(r.project_title)}</a>` : '<span class="muted">—</span>'}</td></tr>`,
        )
        .join('')}</tbody></table>`
    : `<p class="muted empty">${t('noActivity')}</p>`
}`,
    { active: 'activity' },
  );
}

// ---------- presenter ----------

export function presenterPage(env: Env, p: Project, v: Version, m: Manifest, token: string) {
  const { lang, t } = ui(env);
  const base = publicBase(env);
  const data = {
    title: p.title,
    count: m.slides?.length ?? 0,
    kind: m.kind,
    slides: (m.slides ?? []).map((s) => ({ title: s.title, notes: s.notes ?? '' })),
    viewer: `${base}/p/${p.slug}`,
    origin: new URL(base).origin,
    token,
    version: v.n,
    t: clientStrings(lang, 'a.'),
  };
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(t('present'))} · ${esc(p.title)}</title>
<link rel="stylesheet" href="/admin/presenter.css">
<style>:root{--brand:${esc(env.BRAND_COLOR)}}</style>
</head>
<body>
<div id="app"></div>
<script>window.PRESENTER = ${jsonForScript(data)};</script>
<script type="module" src="/admin/presenter.js"></script>
</body>
</html>`;
}
