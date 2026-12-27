import type { Env } from "./env";
import { type Row, hasSc, save, scSearch, ytArtist, ytSearch } from "./sources";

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
