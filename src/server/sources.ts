import { splitTitle, splitTitles } from "../shared/title";
import { allow } from "./auth";
import type { Env } from "./env";

export type Row = { id: string; source: "yt" | "sc" | "me"; title: string; artist: string; artist_id: string | null; art: string; tags: string; url: string; duration_ms: number; popularity: number };
const YT = "https://www.googleapis.com/youtube/v3/";
const pop = (n: unknown) => Math.min(100, Math.log10(1 + (Number(n) || 0)) * 10);
const tag = (s: string) => s.toLowerCase().replace(/ music$/, "").replace(/[^\p{L}\p{N} &-]/gu, "").trim();
const join = (t: string[]) => [...new Set(t.map(tag).filter((x) => x && x !== "music" && x.length < 28))].slice(0, 10).join(",");

export async function cached<T>(env: Env, key: string, ttlMs: number, make: () => Promise<T>): Promise<T> {
  const hit = await env.DB.prepare("SELECT json FROM cache WHERE key=? AND expires>?").bind(key, Date.now()).first<{ json: string }>();
  if (hit) return JSON.parse(hit.json);
  const value = await make();
  await env.DB.prepare("INSERT OR REPLACE INTO cache VALUES (?,?,?)").bind(key, JSON.stringify(value), Date.now() + ttlMs).run();
  return value;
}
/** Saves songs and lines up their channels for the collector. Unchanged songs are skipped, because the database allows only so many writes a day. */
export async function save(env: Env, rows: Row[], turn = 4000): Promise<number> {
  if (!rows.length) return 0;
  const st = env.DB.prepare("INSERT INTO tracks (id,source,title,artist,artist_id,art,tags,url,duration_ms,popularity,updated) VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,artist=excluded.artist,artist_id=coalesce(excluded.artist_id,artist_id),art=excluded.art,tags=CASE WHEN excluded.tags='' THEN tags ELSE excluded.tags END,duration_ms=excluded.duration_ms,popularity=excluded.popularity,updated=excluded.updated WHERE tracks.updated<excluded.updated-432000000 OR tracks.title<>excluded.title OR tracks.artist<>excluded.artist");
  const channels = [...new Set(rows.flatMap((r) => (r.source === "yt" && r.artist_id?.startsWith("UC") ? ["UU" + r.artist_id.slice(2)] : [])))], line = env.DB.prepare("INSERT OR IGNORE INTO crawl (id,turn) VALUES (?,?)");
  const done = await env.DB.batch([...rows.map((r) => st.bind(r.id, r.source, r.title, r.artist, r.artist_id, r.art, r.tags, r.url, r.duration_ms, r.popularity, Date.now())), ...channels.map((c) => line.bind(c, turn))]);
  return (done ?? []).reduce((n, r) => n + (r.meta?.rows_written ?? 0), 0);
}
async function getJson(url: string, headers?: HeadersInit): Promise<any> {
  const r = await fetch(url, { headers });
  if (!r.ok) {
    const why = await r.json().then((j: any) => j?.error?.errors?.[0]?.reason ?? j?.error?.status ?? "").catch(() => "");
    throw new Error(`${new URL(url).host} answered ${r.status} ${why}`);
  }
  return r.json();
}

/* ---------- YouTube Data API ---------- */
const ytUrl = (env: Env, path: string, p: Record<string, string>) => `${YT}${path}?${new URLSearchParams({ ...p, key: env.YOUTUBE_API_KEY! })}`;
const isoMs = (s: string) => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s ?? ""); return m ? ((+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 1000 : 0; };
function ytRows(j: any, musicOnly = true, searched = ""): Row[] {
  const items: any[] = j.items ?? [], names = splitTitles(items.map((v) => ({ raw: v.snippet.title, author: v.snippet.channelTitle })), searched);
  return items.flatMap((v: any, i) => {
    const ms = isoMs(v.contentDetails?.duration);
    if (v.status?.embeddable === false || (musicOnly && (v.snippet.categoryId !== "10" || ms < 60_000 || ms > 15 * 60_000))) return [];
    const topics = (v.topicDetails?.topicCategories ?? []).map((u: string) => decodeURIComponent(u.split("/").pop()!).replaceAll("_", " "));
    return [{ id: `yt:${v.id}`, source: "yt", ...names[i], artist_id: v.snippet.channelId, art: `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
      tags: join([...topics, ...(v.snippet.tags ?? []).slice(0, 5)]), url: `https://www.youtube.com/watch?v=${v.id}`, duration_ms: ms, popularity: pop(v.statistics?.viewCount) } satisfies Row];
  });
}
const PARTS = "snippet,contentDetails,statistics,status,topicDetails";
/** Leaves out long descriptions, which Saaj never uses. */
const FIELDS = "items(id,snippet(title,channelTitle,channelId,categoryId,tags),contentDetails/duration,statistics/viewCount,status/embeddable,topicDetails/topicCategories)";
export const ytVideos = async (env: Env, ids: string[], musicOnly = true, searched = "") => (ids.length ? ytRows(await getJson(ytUrl(env, "videos", { part: PARTS, fields: FIELDS, id: ids.slice(0, 50).join(",") })), musicOnly, searched) : []);
/** YouTube allows 100 new searches a day for everyone together, so one person can use at most 40. Repeats come from the cache. */
export const ytSearch = (env: Env, q: string, user: string) => cached(env, `yt:s4:${q}`, 7 * 864e5, async () => {
  if (!(await allow(env, `yts:${user}`, 40, 864e5))) throw new Error("saaj-limit");
  const j = await getJson(ytUrl(env, "search", { part: "id", type: "video", videoCategoryId: "10", videoEmbeddable: "true", maxResults: "25", q }));
  return ytVideos(env, j.items.map((i: any) => i.id.videoId), true, q);
});
/** An artist's uploads cost 2 cheap units, where a search would use one of 100 a day. */
export const ytArtist = (env: Env, channel: string) => cached(env, `yt:a2:${channel}`, 3 * 864e5, async () => {
  const j = await getJson(ytUrl(env, "playlistItems", { part: "contentDetails", maxResults: "50", playlistId: `UU${channel.slice(2)}` }));
  return ytVideos(env, j.items.map((i: any) => i.contentDetails.videoId));
});
export const ytChart = (env: Env, region: string) => cached(env, `yt:c2:${region}`, 6 * 3600e3, async () =>
  ytRows(await getJson(ytUrl(env, "videos", { part: PARTS, chart: "mostPopular", videoCategoryId: "10", regionCode: region, maxResults: "50" }))));

/** One page of a playlist (1 unit), and one page of a country's music chart (1 unit). */
export async function ytPlaylistPage(env: Env, id: string, page = "") {
  const j = await getJson(ytUrl(env, "playlistItems", { part: "contentDetails", fields: "nextPageToken,items/contentDetails/videoId", maxResults: "50", playlistId: id, ...(page ? { pageToken: page } : {}) }));
  return { ids: (j.items ?? []).map((i: any) => i.contentDetails.videoId) as string[], next: (j.nextPageToken ?? "") as string };
}
export async function ytChartPage(env: Env, region: string, page = "") {
  const j = await getJson(ytUrl(env, "videos", { part: PARTS, fields: "nextPageToken," + FIELDS, chart: "mostPopular", videoCategoryId: "10", regionCode: region, maxResults: "50", ...(page ? { pageToken: page } : {}) }));
  return { rows: ytRows(j), next: (j.nextPageToken ?? "") as string };
}
/** The list in a pasted YouTube playlist link. Personal mixes (RD…) and private lists (WL, LL) cannot be read. */
export function playlistId(text: string) {
  try { const u = new URL(text), l = u.searchParams.get("list") ?? ""; return /(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname) && /^(PL|UU|FL|OLAK5uy_)[\w-]{10,}$/.test(l) ? l : ""; } catch { return ""; }
}
export async function readPlaylist(env: Env, id: string) {
  let next = "", ids: string[] = [];
  do { const p = await ytPlaylistPage(env, id, next); ids.push(...p.ids); next = p.next; } while (next && ids.length < 200);
  ids = [...new Set(ids)];
  const [info, ...rows] = await Promise.all([getJson(ytUrl(env, "playlists", { part: "snippet", fields: "items/snippet/title", id })), ...[0, 50, 100, 150].map((i) => ytVideos(env, ids.slice(i, i + 50), id.startsWith("UU")))]);
  // A channel's uploads are cut down to its music; a playlist someone made is kept whole.
  // Longer lists carry on being collected in the background, first in line.
  if (next) await env.DB.prepare("INSERT INTO crawl (id,page,pages,turn) VALUES (?,?,4,4) ON CONFLICT(id) DO NOTHING").bind(id, next).run();
  return { name: String(info.items?.[0]?.snippet?.title ?? "YouTube playlist").slice(0, 80), rows: (rows as Row[][]).flat(), more: !!next };
}

/* ---------- SoundCloud API ---------- */
export const hasSc = (env: Env) => !!(env.SOUNDCLOUD_CLIENT_ID && env.SOUNDCLOUD_CLIENT_SECRET);
async function sc(env: Env, path: string) {
  const token = await cached(env, "sc:token", 50 * 60e3, async () => {
    const r = await fetch("https://secure.soundcloud.com/oauth/token", { method: "POST", body: new URLSearchParams({ grant_type: "client_credentials" }), headers: { authorization: `Basic ${btoa(`${env.SOUNDCLOUD_CLIENT_ID}:${env.SOUNDCLOUD_CLIENT_SECRET}`)}` } });
    if (!r.ok) throw new Error(`SoundCloud sign-in answered ${r.status}`);
    return ((await r.json()) as any).access_token as string;
  });
  const j = await getJson(`https://api.soundcloud.com${path}`, { authorization: `OAuth ${token}` });
  return (j.collection ?? j).flatMap((t: any) => {
    const id = String(t.urn ?? t.id ?? "").split(":").pop();
    if (!id || (t.access && t.access !== "playable")) return [];
    return [{ id: `sc:${id}`, source: "sc", ...splitTitle(t.title, t.user?.username ?? "Unknown"), artist_id: t.user?.urn ?? null, art: (t.artwork_url ?? t.user?.avatar_url ?? "").replace("-large.", "-t500x500."),
      tags: join([t.genre ?? "", ...((t.tag_list ?? "").match(/"[^"]+"|\S+/g) ?? [])]), url: t.permalink_url, duration_ms: t.duration ?? 0, popularity: pop(t.playback_count) } satisfies Row];
  }) as Row[];
}
export const scSearch = (env: Env, q: string) => cached(env, `sc:s:${q}`, 864e5, () => sc(env, `/tracks?${new URLSearchParams({ q, access: "playable", limit: "25", linked_partitioning: "true" })}`));
export const scRelated = (env: Env, id: string) => cached(env, `sc:r:${id}`, 3 * 864e5, () => sc(env, `/tracks/soundcloud:tracks:${id}/related?access=playable&limit=30&linked_partitioning=true`));

/* ---------- Pasted links: work without any API key ---------- */
export async function resolveLink(env: Env, text: string): Promise<Row | null> {
  let u: URL;
  try { u = new URL(text); } catch { return null; }
  const host = u.hostname.replace(/^(www|m|music)\./, "");
  if (host === "youtu.be" || host === "youtube.com") {
    const id = host === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v") ?? /^\/(?:shorts|embed|live)\/([\w-]{11})/.exec(u.pathname)?.[1];
    if (!id || !/^[\w-]{11}$/.test(id)) return null;
    if (env.YOUTUBE_API_KEY) return (await ytVideos(env, [id], false))[0] ?? null;
    const url = `https://www.youtube.com/watch?v=${id}`;
    const j = await getJson(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`);
    return { id: `yt:${id}`, source: "yt", ...splitTitle(j.title, j.author_name), artist_id: null, art: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, tags: "", url, duration_ms: 0, popularity: 30 };
  }
  if (host === "soundcloud.com" || host === "on.soundcloud.com") {
    const j = await getJson(`https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u.origin + u.pathname)}`);
    const id = /tracks(?:\/|%2F)(?:soundcloud(?::|%3A|%253A)tracks(?::|%3A|%253A))?(\d+)/i.exec(j.html ?? "")?.[1];
    if (!id) return null;
    return { id: `sc:${id}`, source: "sc", title: String(j.title).replace(/ by [^]*$/, ""), artist: String(j.author_name).replace(/^"|"$/g, ""), artist_id: null, art: j.thumbnail_url ?? "", tags: "", url: u.origin + u.pathname, duration_ms: 0, popularity: 30 };
  }
  return null;
}
