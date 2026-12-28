import type { Env } from "./env";
import { type Row, hasSc, save, scSearch, ytArtist, ytSearch } from "./sources";

export const COLS = "t.id,t.source,t.title,t.artist,t.artist_id,t.art,t.tags,t.url,t.duration_ms,t.popularity";

export type Found = { on: boolean; rows: Row[]; problem?: string };
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const searchKey = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 200);

const explain = (name: string, e: unknown) => {
  const m = String(e); console.warn(m);
  if (/saaj-limit/.test(m)) return `You've used today's ${name} searches. Songs already in Saaj still show.`;
  if (/quota|429|rateLimit/i.test(m)) return `${name}'s search limit is used up for now. Songs already in Saaj still show.`;
  if (/key|answered 40[013]/i.test(m)) return `${name} refused Saaj's key. Check it in the server settings.`;
  return `${name} didn't answer. Try again in a moment.`;
};
const ask = async (name: string, on: boolean, get: () => Promise<Row[]>): Promise<Found> => {
  if (!on) return { on, rows: [] };
  try { return { on, rows: await get() }; } catch (e) { return { on, rows: [], problem: explain(name, e) }; }
};

const wordsOf = (s: string): string[] => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
/** Songs already in Saaj: the listener's own files first, then the shared collection through its word index. */
export async function searchHere(env: Env, user: string, q: string): Promise<Row[]> {
  const words = wordsOf(q).slice(0, 8), plain = q.split(" ").slice(0, 8);
  const [own, all] = await env.DB.batch<Row>([
    env.DB.prepare(`SELECT ${COLS} FROM tracks t WHERE t.owner=? ${plain.map(() => "AND lower(t.title||' '||t.artist||' '||t.tags) LIKE ? ESCAPE '\\'").join(" ")} LIMIT 20`).bind(user, ...plain.map((w) => `%${w.replace(/[\\%_]/g, "\\$&")}%`)),
    // A cap on matches keeps very common words cheap.
    env.DB.prepare(`SELECT ${COLS} FROM (SELECT rowid AS r FROM song_index WHERE song_index MATCH ? LIMIT 800) x JOIN tracks t ON t.rowid=x.r WHERE t.owner IS NULL`).bind(words.length ? words.map((w) => `"${w}"*`).join(" ") : '"\u0001"'),
  ]);
  const score = (r: Row) => { const t = new Set(wordsOf(r.title)), both = new Set([...t, ...wordsOf(r.artist)]); return r.popularity + (words.every((w) => both.has(w)) ? 40 : 0) + (isSong(r, words) ? 40 : 0) + (norm(r.artist) === norm(q) ? 20 : 0); };
  return [...own.results, ...all.results.map((r) => [score(r), r] as const).sort((a, b) => b[0] - a[0]).slice(0, 40).map((x) => x[1])];
}
/** True when the words typed are exactly this song's title, with or without its artist. */
function isSong(r: Row, words: string[]) {
  const t = wordsOf(r.title.replace(/[([].*$/, "")), a = new Set(wordsOf(r.artist));
  return t.length > 0 && t.every((w) => words.includes(w)) && words.every((w) => t.includes(w) || a.has(w));
}
/** Good enough to leave YouTube's few daily searches alone: the well-known song itself, or plenty of close matches. */
export function enough(rows: Row[], q: string) {
  const words = wordsOf(q), yt = rows.filter((r) => r.source === "yt");
  if (yt.some((r) => r.popularity >= 60 && isSong(r, words))) return true;
  return yt.filter((r) => { const b = new Set([...wordsOf(r.title), ...wordsOf(r.artist)]); return words.every((w) => b.has(w)); }).length >= 12;
}

/** Asks both services at once and keeps their results apart: YouTube's rules forbid blending others into its results. */
export async function searchServices(env: Env, user: string, q: string) {
  const [youtube, soundcloud] = await Promise.all([
    ask("YouTube", !!env.YOUTUBE_API_KEY, async () => {
      const rows = await ytSearch(env, q, user), artist = rows.find((r) => r.artist_id && norm(r.artist) === norm(q));
      if (!artist) return rows;
      // Searching for an artist also brings their own uploads, which costs no extra search.
      const more = await ytArtist(env, artist.artist_id!).catch(() => [] as Row[]), have = new Set(rows.map((r) => r.id));
      return [...rows, ...more.filter((r) => !have.has(r.id)).sort((a, b) => b.popularity - a.popularity).slice(0, 25)];
    }),
    ask("SoundCloud", hasSc(env), () => scSearch(env, q)),
  ]);
  await save(env, [...youtube.rows, ...soundcloud.rows]);
  return { youtube, soundcloud };
}
