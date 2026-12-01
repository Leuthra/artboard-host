/**
 * Sends a short message when a prototype is opened, commented on or approved.
 * Channels (all optional): Telegram (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID) and a webhook
 * (NOTIFY_WEBHOOK_URL, receives JSON) that can forward to Slack, WhatsApp gateways, etc.
 */
import type { Env } from './lib';

export type NotifyEvent = {
  type: 'visit' | 'comment' | 'approval';
  project: { id: string; title: string; slug: string };
  text: string; // human readable, already translated
  url?: string; // where to look (admin page)
  data?: Record<string, unknown>;
};

export function notify(env: Env, waitUntil: (p: Promise<unknown>) => void, event: NotifyEvent) {
  const jobs: Promise<unknown>[] = [];
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    jobs.push(
      fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: env.TELEGRAM_CHAT_ID,
          text: event.url ? `${event.text}\n${event.url}` : event.text,
          disable_web_page_preview: true,
        }),
      }),
    );
  }
  if (env.NOTIFY_WEBHOOK_URL) {
    jobs.push(
      fetch(env.NOTIFY_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event: event.type, project: event.project, text: event.text, url: event.url, ...event.data }),
      }),
    );
  }
  if (jobs.length) waitUntil(Promise.allSettled(jobs).then((r) => r.forEach((x) => x.status === 'rejected' && console.error('notify failed', x.reason))));
}

/** Absolute URL of the admin page of a project, for notifications. */
export function adminUrl(env: Env, projectId: string) {
  const host = env.ADMIN_HOST.split(',')[0]?.trim();
  if (!host) return undefined;
  const proto = host.startsWith('localhost') ? 'http' : new URL(env.PUBLIC_ORIGIN).protocol.replace(':', '');
  return `${proto}://${host}/admin/projects/${projectId}`;
}
