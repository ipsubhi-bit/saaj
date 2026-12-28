import type { Env } from "./env";
import { save, ytChartPage, ytPlaylistPage, ytVideos } from "./sources";

/**
 * Runs every 5 minutes. Reading a playlist, channel or chart costs 1 of YouTube's 10,000 daily units, while a search uses one of only 100,
 * so Saaj reads songs in advance and searches its own copy. YouTube requires stored details to be refreshed or deleted within 30 days.
 */
const DAY = 864e5, FRESH = 20 * DAY, SCAN = 400;
/** Cloudflare's free plan allows 100,000 written rows a day for everything, so the collector leaves room for the app itself. */
export const DAILY_WRITES = 60_000, MAX_SONGS = 150_000;

type Turn = { id: string; page: string; pages: number; turn: number };
const note = (env: Env, k: string) => env.DB.prepare("SELECT value FROM notes WHERE key=?").bind(k).first<{ value: string }>().then((r) => r?.value ?? "");
const setNote = (env: Env, k: string, v: string) => env.DB.prepare("INSERT OR REPLACE INTO notes VALUES (?,?)").bind(k, v).run();
const marks = (n: number) => Array(n).fill("?").join();

/** Reads one page of 50 songs from whatever is due next. */
async function readNext(env: Env, now: number) {
  const t = await env.DB.prepare("SELECT id,page,pages,turn FROM crawl WHERE turn<=? ORDER BY turn LIMIT 1").bind(now).first<Turn>();
  if (!t) return { what: "nothing due", songs: 0, writes: 0 };
  const chart = t.id.startsWith("chart:"), artist = t.id.startsWith("UU"), done = t.pages < 0;
  let songs = 0, writes = 0, next = "", failed = "";
  try {
    if (chart) {
      const r = await ytChartPage(env, t.id.slice(6), t.page);
      next = r.next; songs = r.rows.length; writes = await save(env, r.rows, 5000);
    } else {
      const r = await ytPlaylistPage(env, t.id, t.page), ids = [...new Set(r.ids)];
      const known = ids.length ? new Set((await env.DB.prepare(`SELECT id FROM tracks WHERE id IN (${marks(ids.length)})`).bind(...ids.map((i) => "yt:" + i)).all<{ id: string }>()).results.map((x) => x.id)) : new Set();
      const rows = await ytVideos(env, ids.filter((i) => !known.has("yt:" + i)));
      next = r.next; songs = rows.length; writes = await save(env, rows, 5000);
    }
  } catch (e) {
    failed = String(e);
    // A used-up allowance or a passing fault: keep this one's place and try again later.
    if (!/ (400|404) /.test(failed + " ")) { console.warn("collector", t.id, failed); return { what: t.id, songs: 0, writes: 0, failed }; }
  }
  // First everything is read through, sharing turns fairly. After that only the newest page, every few days.
  const pages = done ? -1 : t.pages + 1, most = artist ? 20 : 100, more = !done && next && !failed && pages < most, base = Math.floor(t.turn / 1000) * 1000;
  const up = failed ? env.DB.prepare("UPDATE crawl SET page='',pages=-1,turn=? WHERE id=?").bind(now + 14 * DAY, t.id)
    : more ? env.DB.prepare("UPDATE crawl SET page=?,pages=?,turn=? WHERE id=?").bind(next, pages, base + pages, t.id)
    : env.DB.prepare("UPDATE crawl SET page='',pages=-1,turn=? WHERE id=?").bind(now + (chart ? 1 : 4) * DAY, t.id);
  writes += (await up.run()).meta.rows_written ?? 2;
  return { what: t.id, songs, writes, ...(failed ? { failed } : {}) };
}

/** Walks through the collection, refreshing details before they are 30 days old and removing videos that no longer exist. */
export async function refresh(env: Env, now: number) {
  const from = (await note(env, "refresh")) || "yt:";
  const { results: seen } = await env.DB.prepare("SELECT id,updated FROM tracks WHERE id>? AND id<'yt;' ORDER BY id LIMIT ?").bind(from, SCAN).all<{ id: string; updated: number }>();
  const old = seen.filter((r) => r.updated < now - FRESH).slice(0, 50), end = old.length === 50 ? old[49].id : seen.length === SCAN ? seen[SCAN - 1].id : "yt:";
  let writes = 0, gone: string[] = [];
  if (old.length) {
    const rows = await ytVideos(env, old.map((r) => r.id.slice(3)), false), alive = new Set(rows.map((r) => r.id));
    writes = await save(env, rows, 5000);
    // An empty answer for a long list looks like a fault, not fifty deleted videos.
    gone = rows.length || old.length < 10 ? old.filter((r) => !alive.has(r.id)).map((r) => r.id) : [];
    if (gone.length) {
      const m = marks(gone.length), kept = "(SELECT track_id FROM likes UNION SELECT track_id FROM playlist_tracks)";
      const res = await env.DB.batch([
        env.DB.prepare(`DELETE FROM tracks WHERE id IN (${m}) AND id NOT IN ${kept}`).bind(...gone),
        env.DB.prepare(`UPDATE tracks SET title='No longer on YouTube',artist='',art='',tags='',popularity=0,updated=? WHERE id IN (${m})`).bind(now, ...gone),
      ]);
      for (const r of res) writes += r.meta.rows_written ?? 0;
    }
  }
  if (end !== from) { await setNote(env, "refresh", end); writes += 2; }
  return { refreshed: old.length - gone.length, removed: gone.length, writes };
}

export async function collect(env: Env, now = Date.now()) {
  if (!env.YOUTUBE_API_KEY) return { stopped: "no YouTube key" };
  const day = new Date(now).toISOString().slice(0, 10), [d, n] = ((await note(env, "writes")) || "|0").split("|"), used = d === day ? Number(n) : 0;
  if (used >= DAILY_WRITES) return { stopped: "daily budget used", used };
  if (d !== day) {
    await env.DB.prepare("DELETE FROM cache WHERE expires<?").bind(now).run();
    await setNote(env, "songs", String((await env.DB.prepare("SELECT count(*) AS n FROM tracks WHERE owner IS NULL").first<{ n: number }>())?.n ?? 0));
  }
  const total = Number(await note(env, "songs"));
  const tidy = await refresh(env, now).catch((e) => { console.warn("refresh", String(e)); return { refreshed: 0, removed: 0, writes: 0 }; });
  const read = total < MAX_SONGS ? await readNext(env, now) : { what: "full", songs: 0, writes: 0 };
  const spent = used + tidy.writes + read.writes + 4;
  await env.DB.batch([
    env.DB.prepare("INSERT OR REPLACE INTO notes VALUES ('writes',?)").bind(`${day}|${spent}`),
    env.DB.prepare("INSERT OR REPLACE INTO notes VALUES ('songs',?)").bind(String(Math.max(0, total + read.songs - tidy.removed))),
  ]);
  const log = { read: read.what, songs: read.songs, ...("failed" in read ? { failed: read.failed } : {}), refreshed: tidy.refreshed, removed: tidy.removed, total: total + read.songs - tidy.removed, spent };
  console.log("collector", JSON.stringify(log));
  return log;
}
