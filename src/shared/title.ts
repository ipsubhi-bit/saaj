const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const TAG = /\s*[([][^)\]]*\b(official|video|audio|lyrics?|lyrical|remaster(ed)?|visuali[sz]er|4k|8k|hd)\b[^)\]]*[)\]]/gi;
/** "Song (Lyrics) - Singer": a label like this sits right after the song, so the song comes first. */
const SONG_FIRST = /^[^|]*?[([][^)\]|]*\b(video|audio|lyrics?|lyrical)\b[^)\]|]*[)\]]\s+[-–—]\s+\S/i;
/** Words that describe the upload, not the song. */
const LEAD = /^(lyrical( video)?|lyrics?|full (video )?song|official video|video|audio)\s*:\s*/i;
const TAIL = /\s+(full (video |audio )?song( with lyrics)?( hd)?|lyrical( video)?|with lyrics)$/i;
const ONLY = /^(full |official |lyrical |lyric |music |hd |4k |8k |8k\/4k )*(video|audio|song|lyrics?|lyrical)( song)?$/i;
const tidy = (s: string) => s.replace(/\s+[-–—]\s*$/, "").replace(/\s{2,}/g, " ").trim();

/** Turns a raw upload title and channel name into a clean song title and artist. */
export function splitTitle(raw: string, author: string, singer: (name: string, other: string) => boolean = () => false): { title: string; artist: string } {
  const channel = author.replace(/ - Topic$/, "").replace(/VEVO$/, "").replace(/^"|"$/g, "").trim();
  const parts = raw.replace(TAG, "").replace(/\s+M\/V$/i, "").split("|").map((p) => tidy(p.replace(LEAD, "").trim())).filter(Boolean);
  const first = parts[0] ?? "";
  // "Singer | Song | Film"
  if (parts[1] && raw.split("|")[0].trim() === first && singer(first, parts[1])) return { title: tidy(parts[1].replace(/\s+[-–—]\s+(lyrical|title track|full|official).*$/i, "").replace(TAIL, "")) || parts[1], artist: first };
  const m = /^(.{1,60}?)\s+[-–—]\s+(.+)$/.exec(first);
  if (!m) return { title: tidy(first.replace(TAIL, "")) || first || raw, artist: channel };
  const left = m[1], right = tidy(m[2].replace(TAIL, "")) || m[2];
  // "Song - Full Video Song" names no artist at all.
  if (ONLY.test(m[2])) return { title: left, artist: channel };
  // Some channels write "Song - Artist"; the label or the channel name tells us which side is the artist.
  if (SONG_FIRST.test(raw) || singer(right, left) || (norm(channel) !== "" && norm(right).startsWith(norm(channel)))) return { title: left, artist: right };
  return { title: right, artist: left };
}

/** Reads a list together: the name credited more often across the list is the singer, which settles unclear titles. */
export function splitTitles(list: { raw: string; author: string }[], searched = "") {
  const seen = new Map<string, number>(), count = (s: string) => seen.get(norm(s)) ?? 0;
  for (const x of list) for (const a of new Set(splitTitle(x.raw, x.author).artist.split(/\s*(?:,|&|\bx\b|\bft\.?|\bfeat\.?)\s*/i).map(norm))) if (a) seen.set(a, (seen.get(a) ?? 0) + 1);
  const singer = (name: string, other: string) => count(name) > count(other) && (count(name) > 1 || norm(name) === norm(searched));
  return list.map((x) => splitTitle(x.raw, x.author, singer));
}
