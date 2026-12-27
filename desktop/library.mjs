import { createReadStream } from "node:fs";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { extname, join, basename } from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { parseFile } from "music-metadata";

const TYPES = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".flac": "audio/flac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/ogg" };

/** Finds songs in the chosen folder. Only files found here can ever be read through the app. */
export class Library {
  constructor(cacheFile) { this.cacheFile = cacheFile; this.paths = new Map(); }
  async scan(folder) {
    let cache = {}; try { cache = JSON.parse(await readFile(this.cacheFile, "utf8")); } catch { /* first run */ }
    const found = [], next = {}; this.paths.clear();
    const walk = async (dir, depth) => { if (depth > 8) return; for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) { const p = join(dir, e.name); if (e.isDirectory()) await walk(p, depth + 1); else if (e.isFile() && TYPES[extname(p).toLowerCase()]) found.push(p); } };
    await walk(folder, 0);
    const files = [], queue = found.slice(0, 20000);
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let p; (p = queue.pop()); ) {
        try {
          const s = await stat(p), tag = `${s.size}:${s.mtimeMs}`; let m = cache[p]?.tag === tag ? cache[p] : null;
          if (!m) { const { common: c, format: f } = await parseFile(p, { duration: true, skipCovers: true }); m = { tag, title: c.title || basename(p, extname(p)), artist: c.artist || "Unknown artist", genre: (c.genre ?? []).join(","), durationMs: Math.round((f.duration ?? 0) * 1000) }; }
          next[p] = m; const id = createHash("sha256").update(p).digest("hex").slice(0, 32); this.paths.set(id, p);
          files.push({ key: `${m.title}|${m.artist}|${Math.round(m.durationMs / 1000)}|${s.size}`, title: m.title, artist: m.artist, genre: m.genre, durationMs: m.durationMs, uri: `saaj-file://song/${id}` });
        } catch { /* unreadable or damaged file */ }
      }
    }));
    await writeFile(this.cacheFile, JSON.stringify(next)).catch(() => {});
    return files;
  }
  /** Answers byte ranges, which seeking needs. */
  async respond(req) {
    const p = this.paths.get(new URL(req.url).pathname.slice(1));
    if (!p) return new Response("Not found", { status: 404 });
    const { size } = await stat(p), m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? ""), start = m ? Number(m[1]) : 0, end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(createReadStream(p, { start, end })), { status: m ? 206 : 200, headers: { "content-type": TYPES[extname(p).toLowerCase()], "accept-ranges": "bytes", "content-length": String(end - start + 1), ...(m ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) } });
  }
}
