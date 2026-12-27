import type { Env } from "./env";
const hex = (b: ArrayBuffer | Uint8Array) => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, "0")).join("");
export const sha = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
export const randomHex = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));

export async function hashPassword(pw: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
  return hex(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: 100_000 }, key, 256));
}
export function same(a: string, b: string) {
  let d = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return d === 0;
}
/** Counts an attempt; false once the limit for the window is passed. */
export async function allow(env: Env, key: string, limit: number, windowMs: number) {
  const now = Date.now();
  const r = await env.DB.prepare("INSERT INTO attempts (key,n,reset) VALUES (?1,1,?2) ON CONFLICT(key) DO UPDATE SET n=CASE WHEN reset<?3 THEN 1 ELSE n+1 END, reset=CASE WHEN reset<?3 THEN ?2 ELSE reset END RETURNING n")
    .bind(key, now + windowMs, now).first<{ n: number }>();
  return (r?.n ?? 1) <= limit;
}
export async function createSession(env: Env, userId: string) {
  const token = randomHex(32);
  await env.DB.prepare("INSERT INTO sessions VALUES (?,?,?)").bind(await sha(token), userId, Date.now()).run();
  return token;
}
export async function readSession(env: Env, token: string | undefined) {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const hash = await sha(token);
  const row = await env.DB.prepare("SELECT s.user_id AS id, u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.hash=?").bind(hash).first<{ id: string; email: string }>();
  return row && { ...row, session: hash };
}
