const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const TAG = /\s*[([][^)\]]*\b(official|video|audio|lyrics?|lyrical|remaster(ed)?|visuali[sz]er|4k|8k|hd)\b[^)\]]*[)\]]/gi;
/** "Song (Lyrics) - Singer": a label like this sits right after the song, so the song comes first. */
const SONG_FIRST = /^[^|]*?[([][^)\]|]*\b(video|audio|lyrics?|lyrical)\b[^)\]|]*[)\]]\s+[-–—]\s+\S/i;
/** Words that describe the upload, not the song. */
const LEAD = /^(lyrical( video)?|lyrics?|full (video )?song|official video|video|audio)\s*:\s*/i;
const TAIL = /\s+(full (video |audio )?song( with lyrics)?( hd)?|lyrical( video)?|with lyrics)$/i;
const ONLY = /^(full |official |lyrical |lyric |music )*(video|audio|song|lyrics?|lyrical)( song)?$/i;
const tidy = (s: string) => s.replace(/\s+[-–—]\s*$/, "").replace(/\s{2,}/g, " ").trim();

/** Turns a raw upload title and channel name into a clean song title and artist. */
export function splitTitle(raw: string, author: string, known?: Set<string>): { title: string; artist: string } {
  const channel = author.replace(/ - Topic$/, "").replace(/VEVO$/, "").replace(/^"|"$/g, "").trim();
  const parts = raw.replace(TAG, "").replace(/\s+M\/V$/i, "").split("|").map((p) => tidy(p.replace(LEAD, "").trim())).filter(Boolean);
  const first = parts[0] ?? "";
  const isName = (s: string) => !!known?.has(norm(s));
  // "Singer | Song | Film"
  if (parts[1] && isName(first)) return { title: tidy(parts[1].replace(/\s+[-–—]\s+(lyrical|title track|full|official).*$/i, "").replace(TAIL, "")) || parts[1], artist: first };
  const m = /^(.{1,60}?)\s+[-–—]\s+(.+)$/.exec(first);
  if (!m) return { title: tidy(first.replace(TAIL, "")) || first || raw, artist: channel };
  const left = m[1], right = tidy(m[2].replace(TAIL, "")) || m[2];
  // "Song - Full Video Song" names no artist at all.
  if (ONLY.test(m[2])) return { title: left, artist: channel };
  // Some channels write "Song - Artist"; the label or the channel name tells us which side is the artist.
  if (SONG_FIRST.test(raw) || (isName(right) && !isName(left)) || (norm(channel) !== "" && norm(right).startsWith(norm(channel)))) return { title: left, artist: right };
  return { title: right, artist: left };
}

/** Reads a list together: a name credited on two or more songs is a singer, which settles unclear titles in the same list. One is enough if that name was searched for. */
export function splitTitles(list: { raw: string; author: string }[], searched = "") {
  const seen = new Map<string, number>();
  for (const x of list) { const a = norm(splitTitle(x.raw, x.author).artist); if (a) seen.set(a, (seen.get(a) ?? 0) + 1); }
  const known = new Set([...seen].filter(([a, n]) => n > 1 || a === norm(searched)).map(([a]) => a));
  return list.map((x) => splitTitle(x.raw, x.author, known));
}
