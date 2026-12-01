/**
 * Admin accounts.
 *
 * The owner signs in with ADMIN_PASSWORD (no email). Team members are rows in `users` with a role:
 *   viewer – sees everything, can reply to comments, changes nothing
 *   editor – creates and edits prototypes, uploads, share links
 *   admin  – also manages team members, sees the activity log, deletes prototypes
 */
import { type Env, checkPassword, now, safeEqual, sign, verify } from './lib';

export type Role = 'viewer' | 'editor' | 'admin';
export type User = { id: string; email: string; name: string; role: Role };
type UserRow = User & { password_hash: string };

export const ROLES: Role[] = ['viewer', 'editor', 'admin'];
const RANK: Record<Role, number> = { viewer: 0, editor: 1, admin: 2 };
export const can = (user: User, role: Role) => RANK[user.role] >= RANK[role];

const OWNER: User = { id: 'owner', email: '', name: 'Owner', role: 'admin' };
export const SESSION_TTL = 60 * 60 * 24 * 7;

/** Returns the user for a sign-in attempt, or null. An empty email means the owner. */
export async function signIn(env: Env, email: string, password: string): Promise<User | null> {
  email = email.trim().toLowerCase();
  if (!email || email === 'owner') {
    return env.ADMIN_PASSWORD && (await safeEqual(env.SESSION_SECRET, password, env.ADMIN_PASSWORD)) ? OWNER : null;
  }
  const row = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first<UserRow>();
  if (!row || !(await checkPassword(password, row.password_hash))) return null;
  await env.DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').bind(now(), row.id).run();
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

// The session cookie is "<expiry>.<user id>.<signature>". The signature covers the user's password
// (ADMIN_PASSWORD for the owner, the stored hash for others), so a password change ends old sessions.
async function secretOf(env: Env, id: string): Promise<{ user: User; marker: string } | null> {
  if (id === 'owner') return { user: OWNER, marker: env.ADMIN_PASSWORD };
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<UserRow>();
  return row ? { user: { id: row.id, email: row.email, name: row.name, role: row.role }, marker: row.password_hash } : null;
}

const sessionData = (exp: string, id: string, marker: string) => `admin:${exp}:${id}:${marker}`;

export async function makeSession(env: Env, user: User) {
  const found = await secretOf(env, user.id);
  if (!found) throw new Error('unknown user');
  const exp = String(now() + SESSION_TTL);
  return `${exp}.${user.id}.${await sign(env.SESSION_SECRET, sessionData(exp, user.id, found.marker))}`;
}

export async function sessionUser(env: Env, value: string | undefined): Promise<User | null> {
  const [exp, id, sig] = (value ?? '').split('.');
  if (!exp || !id || !sig || Number(exp) < now()) return null;
  const found = await secretOf(env, id);
  if (!found) return null;
  return (await verify(env.SESSION_SECRET, sessionData(exp, id, found.marker), sig)) ? found.user : null;
}

export const actorName = (u: User) => u.name || u.email || 'Owner';

export async function audit(env: Env, actor: User | string, action: string, projectId: string | null = null, detail = '') {
  await env.DB.prepare('INSERT INTO audit_log (at, actor, action, project_id, detail) VALUES (?, ?, ?, ?, ?)')
    .bind(now(), typeof actor === 'string' ? actor : actorName(actor), action, projectId, detail.slice(0, 500))
    .run();
}
