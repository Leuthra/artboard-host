# Artboard Host

Share HTML design prototypes on your own domain, with your own brand, in a Figma-style play mode.

Upload an export zip and you get a clean link like `preview.yourstudio.com/p/acme/mobile-app/home`.
Your client clicks through the real prototype inside a device frame. Nothing is loaded from the tool
you designed it in.

Built for **Claude Design** exports (it reads their `canvas.json`), and works with any folder of HTML pages.

![Viewer with a browser frame](docs/viewer-desktop.png)

| Phone frame with status bar | Device menu |
|---|---|
| ![Phone frame](docs/viewer-phone.png) | ![Device menu](docs/viewer-devices.png) |

| Screen list and grid | Admin |
|---|---|
| ![Grid](docs/viewer-grid.png) | ![Admin](docs/admin.png) |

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

**Admin**
- Drag and drop a zip. Each upload becomes a new version, the link never changes, and you can roll back in one click.
- Optional password per prototype (it protects the files too, not only the page)
- Your name, colour and logo. UI in English or Bahasa Indonesia.

**Hosting**
- One Cloudflare Worker with R2 for files and D1 for metadata. The free plan is enough for most studios.
- Or a single Docker / Podman container on any server (Node.js, SQLite, files on disk).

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

Back up the data with `podman volume export artboard-data > artboard-data.tar`.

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

URL options: `?d=iphone15p` forces a device, `?v=2` opens an older version.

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
- Prototypes are served with `noindex` and `no-referrer`.

## Project layout

```
src/index.ts       routing by hostname (admin vs viewer)
src/admin.ts       admin panel and upload API
src/public.ts      viewer, password gate, prototype files, readable URLs
src/i18n.ts        UI strings (en, id)
src/lib.ts         crypto, paths, MIME types, slugs
server/node.ts     Node.js runtime for Docker / Podman
deploy/            Podman script, env example, nginx example
public/admin/      upload script (unzips in the browser, reads canvas.json)
public/viewer/     viewer script and styles (device frames are pure CSS)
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
