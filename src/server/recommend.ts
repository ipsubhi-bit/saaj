/** Ranking only: no network or database here, so every rule can be tested. */
export type Cand = { id: string; title: string; artist: string; tags: string; popularity: number };
export type Play = Cand & { listenedMs: number; durationMs: number; at: number };
export type Like = Cand & { value: number; at: number };
export type Profile = { artists: Map<string, number>; tags: Map<string, number>; last: Map<string, number>; skips: Map<string, number>; plays: Map<string, number>; blocked: Set<string>; size: number };
export type Options = { now: number; limit: number; adventure?: number; seed?: Cand; coplay?: Map<string, number>; related?: Set<string>; exclude?: Set<string>; random?: () => number };

const DAY = 864e5, HALF_LIFE = 21 * DAY;
export const artistKey = (a: string) => a.toLowerCase().split(/\s*(?:,|&| x | feat\.? | ft\.? )\s*/)[0].trim();
const tagsOf = (c: { tags: string }) => c.tags.split(",").filter(Boolean);
const bump = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v);
/** The same song is often uploaded several times (lyrics, audio, video). */
export const songKey = (c: { title: string; artist: string }) => artistKey(c.artist) + "|" + c.title.toLowerCase().replace(/[([].*$/, "").replace(/\b(ft|feat)\b.*$/, "").replace(/[^\p{L}\p{N}]/gu, "");

/** How much one listen says: finishing is good, bailing out early is bad. */
export function signal(listenedMs: number, durationMs: number) {
  const done = durationMs ? listenedMs / durationMs : listenedMs / 200_000;
  if (listenedMs < 30_000 && done < 0.25) return -0.7;
  return Math.min(1, Math.max(0, (done - 0.2) / 0.6));
}

export function buildProfile(plays: Play[], likes: Like[], now: number): Profile {
  const p: Profile = { artists: new Map(), tags: new Map(), last: new Map(), skips: new Map(), plays: new Map(), blocked: new Set(), size: plays.length + likes.length };
  const learn = (c: Cand, w: number) => {
    bump(p.artists, artistKey(c.artist), w);
    const t = tagsOf(c);
    for (const x of t) bump(p.tags, x, w / Math.sqrt(t.length));
  };
  for (const x of plays) {
    const s = signal(x.listenedMs, x.durationMs);
    learn(x, s * 0.5 ** ((now - x.at) / HALF_LIFE));
    p.last.set(x.id, Math.max(p.last.get(x.id) ?? 0, x.at));
    if (s < 0) bump(p.skips, x.id, 1); else bump(p.plays, x.id, 1);
  }
  for (const l of likes) {
    if (l.value < 0) p.blocked.add(l.id);
    learn(l, (l.value > 0 ? 3 : -2) * 0.5 ** ((now - l.at) / (HALF_LIFE * 4)));
  }
  return p;
}

function tagMatch(tags: string[], weights: Map<string, number>) {
  if (!tags.length || !weights.size) return 0;
  const norm = Math.sqrt([...weights.values()].reduce((a, b) => a + b * b, 0)) || 1;
  return tags.reduce((a, t) => a + (weights.get(t) ?? 0), 0) / (norm * Math.sqrt(tags.length));
}
function similar(a: Cand, b: Cand) {
  if (artistKey(a.artist) === artistKey(b.artist)) return 1;
  const x = tagsOf(a), y = new Set(tagsOf(b));
  const shared = x.filter((t) => y.has(t)).length;
  return shared ? (0.8 * shared) / Math.sqrt(x.length * y.size) : 0;
}

export function rank(cands: Cand[], p: Profile, o: Options): (Cand & { why: string })[] {
  const adv = o.adventure ?? 0.4, random = o.random ?? Math.random;
  const maxCo = Math.max(1, ...(o.coplay?.values() ?? []));
  const seen = new Set<string>(o.seed ? [songKey(o.seed)] : []);
  const pool = cands.flatMap((c) => {
    if (p.blocked.has(c.id) || o.exclude?.has(c.id) || c.id === o.seed?.id) return [];
    const artist = Math.tanh((p.artists.get(artistKey(c.artist)) ?? 0) / 2), taste = tagMatch(tagsOf(c), p.tags);
    const near = o.seed ? similar(c, o.seed) : 0, co = (o.coplay?.get(c.id) ?? 0) / maxCo, rel = o.related?.has(c.id) ? 1 : 0;
    const last = p.last.get(c.id), known = last !== undefined;
    const parts = {
      artist: (1.1 - 0.7 * adv) * artist,
      taste: 1.1 * taste,
      near: 1.3 * near,
      co: 1.2 * Math.sqrt(co),
      rel: 0.9 * rel,
    };
    const score = parts.artist + parts.taste + parts.near + parts.co + parts.rel
      + 0.35 * (c.popularity / 100)
      + (known ? 0.5 * (1 - 2 * adv) * Math.min(1, (p.plays.get(c.id) ?? 0) / 3) : 0.7 * adv)
      - (known ? 1.6 * Math.exp(-(o.now - last) / (0.75 * DAY)) : 0) // heard very recently
      - 0.6 * Math.min(2, p.skips.get(c.id) ?? 0)
      + (0.05 + 0.25 * adv) * random();
    const top = (Object.entries(parts) as [keyof typeof parts, number][]).sort((a, b) => b[1] - a[1])[0];
    const why = top[1] < 0.15 ? (c.popularity >= 70 ? "Popular right now" : "Something different") : top[0] === "artist" ? `You like ${c.artist}` : top[0] === "near" ? (artistKey(c.artist) === artistKey(o.seed!.artist) ? `More from ${c.artist}` : `Similar to ${o.seed!.title}`)
      : top[0] === "taste" ? `Your ${tagsOf(c).sort((a, b) => (p.tags.get(b) ?? 0) - (p.tags.get(a) ?? 0))[0]} side` : top[0] === "co" ? "Often played together" : `Related to ${o.seed?.title ?? "your songs"}`;
    return [{ c, score, why }];
  }).sort((a, b) => b.score - a.score).slice(0, 300);

  // Pick one at a time, marking down anything too close to the last few picks.
  const out: (Cand & { why: string })[] = [], perArtist = new Map<string, number>();
  while (out.length < o.limit && pool.length) {
    let best = -1, bestScore = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const { c, score } = pool[i];
      const crowd = Math.max(0, ...out.slice(-4).map((x) => similar(c, x)));
      const s = score - (0.5 + 0.3 * adv) * crowd - 0.35 * (perArtist.get(artistKey(c.artist)) ?? 0);
      if (s > bestScore) { bestScore = s; best = i; }
    }
    const [{ c, why }] = pool.splice(best, 1);
    if (seen.has(songKey(c))) continue;
    seen.add(songKey(c)); bump(perArtist, artistKey(c.artist), 1);
    out.push({ ...c, why });
  }
  return out;
}
