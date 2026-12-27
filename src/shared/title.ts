const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Turns a raw upload title and channel name into a clean song title and artist. */
export function splitTitle(raw: string, author: string): { title: string; artist: string } {
  const channel = author.replace(/ - Topic$/, "").replace(/VEVO$/, "").replace(/^"|"$/g, "").trim();
  const clean = raw
    .replace(/\s*[([][^)\]]*\b(official|video|audio|lyrics?|remaster(ed)?|visuali[sz]er|4k|hd)\b[^)\]]*[)\]]/gi, "")
    .replace(/\s+M\/V$/i, "")
    .split(/\s+\|\s+/)[0]
    .trim();
  const m = /^(.{1,60}?)\s+[-–—]\s+(.+)$/.exec(clean);
  if (!m) return { title: clean || raw, artist: channel };
  const [, left, right] = m;
  // Some channels write "Song - Artist"; the channel name tells us which side is the artist.
  if (norm(right).startsWith(norm(channel)) && norm(channel) !== "") return { title: left, artist: right };
  return { title: right, artist: left };
}
