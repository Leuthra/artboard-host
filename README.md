# Artboard Host

Share HTML design prototypes on your own domain, with your own brand, in a Figma-style play mode.

Upload an export (a zip of screens, an HTML deck or a PDF) and you get a clean link like `preview.yourstudio.com/p/acme/mobile-app/home`.
Your client clicks through the real prototype inside a device frame. Nothing is loaded from the tool
you designed it in.

Built for **Claude Design** exports (it reads their `canvas.json`), and works with any folder of HTML pages.

![Viewer with a browser frame](docs/viewer-desktop.png)

| Phone frame with status bar | Device menu |
|---|---|
| ![Phone frame](docs/viewer-phone.png) | ![Device menu](docs/viewer-devices.png) |

## Features

**Viewer**
- Play mode with a slim top bar, a tab menu and a `‹ 3 / 10 ›` pill
- Device frames: iPhone 16 Pro Max, 15 Pro, 13 mini, SE, Pixel 8, Galaxy S24, iPad mini / Air / Pro,
  MacBook Air / Pro, browser window, 1920 monitor. You can rotate phones and tablets. Phone frames get a
  status bar tinted to match the page.
- Hotspot hints: click an empty spot and everything clickable flashes blue
- Theme switch (Light / Dark / Blue …) when the export has variants named `Home`, `HomeDark`, `HomeBlue`.
  A suffix counts as a variant when at least 3 screens use it and they sit in a different tab than their base
  (for example a "Dark mode" tab), so names like `Settings` / `SettingsView` are not mistaken for variants.
- Screen list with search, a grid of all screens per tab, fullscreen presenting, keyboard shortcuts
- Readable URLs for every screen: `/p/<project>/<tab>/<screen>`
- Quick Mobile / Tablet / Desktop sizes, also when the viewer itself is opened on a phone or tablet (frameless there, to save space)

**Presentations and documents**
- Decks exported from Claude Design as a single HTML file open in a presentation mode: the slide fills the
  stage, a slide list and a grid of all slides, `/p/<project>/<slide>` URLs, and build animations still play.
- Speaker notes stay hidden unless you turn them on for that project. They are taken out of the hosted HTML either way.
- PDFs (decks, brand guidelines, reports) open the same way, page by page, rendered with pdf.js.
- PowerPoint (`.pptx`, `.key`, `.odp`) is converted to PDF on upload when a [Gotenberg](https://gotenberg.dev)
  converter is configured (`CONVERTER_URL`); the Podman setup can start one for you.
- Presenter view for decks and PDFs: current and next slide, speaker notes, a timer, and an audience window that follows.

| Presentation mode (PDF or HTML deck) | Presenter view |
|---|---|
| ![Slides](docs/slides.png) | ![Presenter](docs/presenter.png) |

**Feedback**
- Comments pinned to a spot on a screen or slide, with replies. The team answers and resolves them from the admin.
- "Approve" or "Request changes" per version, with name, note and time. The admin shows the status everywhere.
- Notifications on Telegram and/or any webhook (Slack, a WhatsApp gateway…) when someone opens a prototype,
  comments or approves.

| In the viewer | In the admin |
|---|---|
| ![Comments in the viewer](docs/comments.png) | ![Comments and approvals in the admin](docs/admin-comments.png) |

**Sharing**
- Personal links per recipient: you see who opened what. Links can expire, ask for an email first, and be revoked.
  A prototype can be set to open only through personal links.
- Analytics: visits, people, time per screen or slide, device, and the email or link behind each visit.
- Link previews (image and title) in WhatsApp, Slack and email, generated on upload.
- Client portals: one page per client (`/c/<client>`) with all their prototypes, behind one password.
- Embed code for websites and docs; side-by-side version compare that follows navigation in both.
- Colour palette (click to copy) and downloadable files (logos, fonts, source files) in the viewer;
  optional download of the original PDF or deck; watermark with the viewer's email.

| Personal links and link preview | Analytics |
|---|---|
| ![Personal links](docs/admin-share.png) | ![Analytics](docs/admin-analytics.png) |

| Client portal | Version compare |
|---|---|
| ![Client portal](docs/portal.png) | ![Version compare](docs/compare.png) |

| Colours and downloads | Screen list and grid |
|---|---|
| ![Colours and downloads](docs/brand-kit.png) | ![Grid](docs/viewer-grid.png) |

**Admin**
- Drag and drop a zip (prototype), an HTML file (deck), a PDF or a PowerPoint. Each upload becomes a new version, the link never changes, and you can roll back in one click.
- Optional password per prototype (it protects the files too, not only the page)
- Team accounts with roles (viewer, editor, admin) and an activity log of who changed what.
- Your name, colour and logo. UI in English or Bahasa Indonesia.

![Admin](docs/admin.png)

**Hosting**
- One Cloudflare Worker with R2 for files and D1 for metadata. The free plan is enough for most studios.
- Or a single Docker / Podman container on any server (Node.js, SQLite, files on disk).

## How it compares

Artboard Host covers the sharing and review part of several tools in one self-hosted app. It is not a design
tool and not a full brand portal. The table compares it with the sharing features of common alternatives,
based on their public documentation as of December 2026 (plans and features change, so check before you decide).

✓ yes · ~ partly or on some plans · ✗ no

| | **Artboard Host** | Figma (prototype sharing) | Pitch / Google Slides | DocSend | Markup.io / Filestage | Frontify / Zeroheight | Tiiny.host |
|---|---|---|---|---|---|---|---|
| Your own domain and brand, no vendor branding | ✓ | ✗ | ✗ | ~ | ~ | ✓ | ✓ |
| Self-hosted, you own the data, no per-seat price | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| Opens Claude Design exports as they are (canvas tabs, decks) | ✓ | ✗ | ✗ | ✗ | ✗ | ✗ | ~ |
| Clickable prototype in device frames | ✓ | ✓ | ✗ | ✗ | ~ | ✗ | ✗ |
| Presentation mode, PDF, PowerPoint | ✓ | ~ | ✓ | ✓ | ✓ | ~ | ~ |
| Presenter view (notes, timer, audience window) | ✓ | ~ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Versions with rollback and side-by-side compare | ✓ | ~ | ~ | ~ | ✓ | ~ | ✗ |
| Comments pinned to the design | ✓ | ✓ | ✓ | ✗ | ✓ | ✓ | ✗ |
| Approve / request changes | ✓ | ~ | ✗ | ✗ | ✓ | ~ | ✗ |
| Who opened it, time per page or slide | ✓ | ✗ | ✓ | ✓ | ~ | ~ | ✓ |
| Personal links: expiry, email gate, revoke | ✓ | ~ | ~ | ✓ | ~ | ~ | ~ |
| Password per link | ✓ | ✓ | ~ | ✓ | ✓ | ✓ | ✓ |
| Client portal (all of a client's work on one page) | ✓ | ~ | ✗ | ✓ | ✓ | ✓ | ✗ |
| Team accounts, roles, activity log | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ~ |
| Link previews in chat apps | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ~ |
| Notifications on open, comment, approval | ✓ (Telegram, webhook) | ✓ | ✓ | ✓ | ✓ | ✓ | ~ |
| Brand colours and downloadable assets | ~ | ~ | ✗ | ✗ | ✗ | ✓ | ✗ |
| Watermark, download control | ✓ | ~ | ~ | ✓ | ~ | ✓ | ~ |
| Embed code | ✓ | ✓ | ✓ | ✓ | ~ | ✓ | ✓ |

**Where the others are still ahead:**
- **Email notifications and email replies to comments.** Artboard Host sends to Telegram or a webhook only.
- **Single sign-on (Google, SAML)** for the team, and per-client accounts instead of shared passwords.
- **Real-time features:** live cursors, "follow the presenter" for remote viewers, live comment updates.
- **A full brand portal** (Frontify, Zeroheight): guideline pages you edit in place, asset libraries with
  search, tags and usage rights.
- **Hosted convenience:** nothing to deploy, back up or update.

## How an export becomes a prototype

| In the export | In the viewer |
|---|---|
| `canvas.json` → `pages` | Tabs, in canvas order |
| `canvas.json` → `artboards` | Screens: title, tab, size (narrower than 768 px gets a phone frame), order by position |
| `canvas.json` → `launch` | First screen |
| Links between pages (`href="Pricing.html"`) | Work as they are. The whole folder is served under `/p/<project>/v/<n>/`, and the viewer follows navigation inside the frame. |
| `README.md`, `canvas.json` | Never served |

Without a `canvas.json` it falls back to a `README.md` with `### Section` headings and
`` - `File.html` — Title `` lines, then to plain HTML files (one tab per folder).

The format is easy to produce by hand. See [`examples/demo`](examples/demo).

## Quick start (local)

Requires Node 24+.

```bash
git clone https://github.com/Leuthra/artboard-host && cd artboard-host
npm install
cp .dev.vars.example .dev.vars
sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .dev.vars   # or edit it by hand
npm run db:migrate:local
npm run dev
```

- Admin: http://localhost:8787/admin (password from `.dev.vars`, default `admin`)
- Viewer: http://127.0.0.1:8787/p/&lt;project&gt;

Admin and viewer are served on different hostnames on purpose (see [Security](#security)).

To try it, run `npm run demo:zip`, create a prototype in the admin and upload `examples/demo.zip`.
For the presentation mode and presenter view, upload `examples/demo-slides.pdf` to another prototype.

## Deploy to Cloudflare

```bash
npx wrangler login
npx wrangler r2 bucket create prototypes
npx wrangler d1 create prototypes          # put the printed database_id in wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put SESSION_SECRET     # at least 32 random characters, e.g. openssl rand -hex 32
npm run deploy
```

Then add two Custom Domains to the Worker (Workers → artboard-host → Settings → Domains & Routes),
for example `admin.yourpreview.com` and `yourpreview.com`, and set these in `wrangler.jsonc`:

| Variable | Example | |
|---|---|---|
| `ADMIN_HOST` | `admin.yourpreview.com` | Hostname that serves the admin panel |
| `PUBLIC_ORIGIN` | `https://yourpreview.com` | Used for share links |
| `BRAND_NAME` | `Acme Preview` | |
| `BRAND_COLOR` | `#E8590C` | |
| `BRAND_LOGO_URL` | `https://…/logo.svg` | Optional |
| `BRAND_HOME_URL` | `https://yourstudio.com` | Optional. The root of the viewer domain redirects here. |
| `UI_LANG` | `en` or `id` | |
| `TIMEZONE` | `Asia/Jakarta` | Dates in the admin panel |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | | Optional notifications (set as secrets) |
| `NOTIFY_WEBHOOK_URL` | | Optional: receives a JSON POST per event |
| `CONVERTER_URL` | `https://gotenberg.example.com` | Optional: Gotenberg for PowerPoint → PDF |

Run `npm run deploy` again after changing them.

## Deploy with Docker / Podman (any VPS)

The same code also runs on plain Node.js: [`server/node.ts`](server/node.ts) swaps the Cloudflare bindings for
a SQLite file (`node:sqlite`) and a folder on disk. The data lives in the `artboard-data` volume.

```bash
git clone https://github.com/Leuthra/artboard-host && cd artboard-host
cp deploy/artboard.env.example deploy/artboard.env && chmod 600 deploy/artboard.env   # then edit it
deploy/podman.sh          # builds the image and starts the container on 127.0.0.1:3870
```

Put a reverse proxy with HTTPS in front of it, for example nginx ([`deploy/nginx.conf`](deploy/nginx.conf)) plus certbot.
`ADMIN_HOST` accepts several hostnames, so `localhost:3870` in it lets you open the admin through an SSH tunnel
(`ssh -L 3870:127.0.0.1:3870 user@server`, then http://localhost:3870/admin) before you have an admin domain.
With Docker, run the same `build` / `run` commands with `docker` instead of `podman`.

Set `WITH_CONVERTER=1` in the env file to also start a Gotenberg container for PowerPoint uploads (about 1 GB of memory).

**Backups.** [`deploy/backup.sh`](deploy/backup.sh) writes a consistent copy of the database plus all files to
`~/backups/artboard/artboard-<date>.tar.gz` and keeps 14 days. Run it daily with the systemd user timer in
[`deploy/systemd/`](deploy/systemd) (install steps are in the `.timer` file). Restore steps are at the top of the script.

## Viewer shortcuts

| Key | |
|---|---|
| `←` `→` | Previous / next screen |
| `R` | Restart |
| `G` | All screens of the tab |
| `L` | Screen list |
| `D` | Device menu |
| `F` | Fullscreen |
| `/` | Search screens |
| `C` | Comments |

URL options: `?d=iphone15p` forces a device, `?v=2` opens an older version, `?embed=1` hides the viewer controls,
`/p/<project>/compare?a=1&b=2` compares two versions.

**Team sign-in.** The owner signs in with `ADMIN_PASSWORD` and an empty email. Add team members under *Team*:
viewers see everything and can reply to comments, editors also upload and change prototypes, admins also manage
the team and see the activity log.

## Security

- **Separate hostnames.** Prototypes run arbitrary JavaScript, so the admin panel lives on its own hostname
  and sends `X-Frame-Options: DENY`. If you can, use a separate registrable domain for previews, not a subdomain
  of a domain that holds other logins.
- **Prototypes share one origin.** All prototypes are served from the viewer hostname, so a script inside one
  prototype could read another password-protected prototype that the same visitor has already unlocked. Only
  upload prototypes you trust, and avoid third-party scripts in them when you share protected work.
- **Passwords.** Per-prototype passwords are hashed with PBKDF2. The unlock cookie expires after 30 days, and
  changing the password signs everyone out. Changing `ADMIN_PASSWORD` ends all admin sessions.
- **Brute force.** A wrong password only delays its own response, so parallel guessing is not blocked. Use a
  long admin password and add a [Cloudflare rate limiting rule](https://developers.cloudflare.com/waf/rate-limiting-rules/)
  for `POST` on `/admin/login` and `/p/*/unlock`, or put the admin hostname behind
  [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) (free for small teams).
- **Admin session.** HMAC-signed, `HttpOnly`, `SameSite=Strict` cookie (`__Host-` prefixed on https). State-changing
  requests must come from the same origin.
- **Configuration.** The Worker refuses to run when `SESSION_SECRET` is shorter than 32 characters or still the example value.
- Anyone with a prototype's link (and its password) can open its older versions with `?v=<n>`.
  Project links are derived from the title, so pick a less guessable link for confidential work.
- **Comments are visible to everyone with access to the prototype.** Commenters' emails are only shown in the admin.
- **Analytics** store a random visitor id (cookie), the device type and browser, and the country when Cloudflare provides it.
  No IP addresses. Add `?notrack=1` to your own links; links opened from the admin already have it.
- **Personal links** are 120-bit random tokens. A revoked or expired link stops working immediately, also for
  people who opened it before.
- **Watermarks** discourage screenshots and leaks, but anyone can remove them in the browser's developer tools.
- Prototypes are served with `noindex` and `no-referrer`.

## Project layout

```
src/index.ts       routing by hostname (admin vs viewer)
src/admin.ts       admin routes: projects, uploads, links, comments, team, clients
src/admin-ui.ts    admin pages
src/auth.ts        team accounts, roles, sessions, activity log
src/notify.ts      Telegram and webhook notifications
src/public.ts      viewer, access rules (password, links, email, portal), analytics, comments, approvals
src/i18n.ts        UI strings (en, id)
src/lib.ts         crypto, paths, MIME types, slugs
server/node.ts     Node.js runtime for Docker / Podman
deploy/            Podman script, backups, systemd timer, env and nginx examples
public/admin/      upload script (unzips in the browser, reads canvas.json), presenter view
public/viewer/     viewers (prototype, slides), comments/analytics module, compare page
migrations/        D1 schema
examples/demo/     small sample export
```

## Development

```bash
npm run typecheck
npm test          # unit tests (Node 24+, runs the TypeScript directly)
npm run dev
```

Requires Node 24 or newer. npm 11+ blocks dependency install scripts by default; `package.json` allows the ones
wrangler needs (`esbuild`, `workerd`). After updating them, run `npm install-scripts approve esbuild workerd`
again so the pinned versions match.

## License

[MIT](LICENSE)

Not affiliated with Anthropic or Figma. "Claude" is a trademark of Anthropic, and "Figma" is a trademark of Figma, Inc.
