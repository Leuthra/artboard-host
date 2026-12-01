import { admin } from './admin';
import { configProblem, type Env } from './lib';
import { publicApp } from './public';

const ADMIN_ASSETS = /^\/admin\/(app\.js|admin\.css|fflate\.js|presenter\.js|presenter\.css)$/;
const VIEWER_ASSETS = /^\/viewer\/(viewer\.js|viewer\.css|slides\.js|collab\.js|compare\.js|pdfjs\/pdf(\.worker)?\.min\.mjs)$/;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Empty values (e.g. an unquoted "#…" read as a comment) fall back to the defaults.
    env = { ...env, BRAND_NAME: env.BRAND_NAME || 'Artboard Host', BRAND_COLOR: env.BRAND_COLOR || '#0D99FF' };
    const url = new URL(request.url);
    // ADMIN_HOST may list several hostnames, separated by commas.
    const isAdminHost = env.ADMIN_HOST.split(',').some((h) => h.trim() === url.host);

    // Fail closed: with a guessable SESSION_SECRET anyone could forge cookies.
    const problem = configProblem(env);
    if (problem) return new Response(isAdminHost ? `Configuration error: ${problem}` : 'Temporarily unavailable', { status: 500 });

    // The admin panel and the prototypes live on different hostnames, so
    // prototype JavaScript can never act with an admin session.
    if (isAdminHost) {
      if (ADMIN_ASSETS.test(url.pathname)) return env.ASSETS.fetch(request);
      if (url.pathname === '/') return Response.redirect(new URL('/admin', url).toString(), 302);
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return admin.fetch(request, env, ctx);
      return new Response('Not found', { status: 404 });
    }

    if (VIEWER_ASSETS.test(url.pathname)) return env.ASSETS.fetch(request);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return new Response('Not found', { status: 404 });
    return publicApp.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
