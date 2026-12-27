// Checks each starter track against the official oEmbed endpoints and writes the seed migration.
import { writeFileSync } from "node:fs";
import { splitTitle } from "../src/shared/title.ts";
const yt = `dQw4w9WgXcQ pop,80s,dance|kJQP7kiw5Fk latin,pop|JGwWNGJdvx8 pop|OPf0YbXqDm0 funk,pop,dance|9bZkp7q19f0 kpop,dance|YQHsXMglC9A soul,pop,ballad|djV11Xbc914 80s,synthpop,pop|fJ9rUzIMcZQ rock,classic rock|hTWKbfoikeg rock,grunge,90s|kXYiU_JCYtU rock,nu metal|eVTXPUF4Oz4 rock,nu metal|YykjpeuMNEk rock,pop,alternative|FTQbiNvZqaY 80s,rock,pop|qeMFqkcPYcg 80s,synthpop|Zi_XLOBDo_Y 80s,pop,funk,dance|Umqb9KENgmk bollywood,hindi,ballad|T94PHkuydcw bollywood,hindi,sufi|5NV6Rdv1a3I funk,electronic,dance|DyDfgMOUjCI pop,alternative|4NRXx6U8ABQ synthpop,pop,rnb|60ItHLz5WEA electronic,dance|5Eqb_-j3FDA punjabi,sufi,pop|BddP6PYo2gs bollywood,hindi,ballad|1w7OgIMMRc4 rock,classic rock,80s|bx1Bh8ZvH84 rock,90s,alternative|sBzrzS1Ag_g psychedelic,alternative,indie|bpOSxM0rNPM rock,indie,alternative|IcrbM1l_BoI electronic,dance,pop`.split("|");
const sc = `forss/flickermood electronic,downtempo|chancetherapper/no-problem-feat-lil-wayne-2-chainz hiphop,rap`.split("|");
const q = (s) => `'${String(s).replaceAll("'", "''")}'`;
// Label uploads whose titles do not carry the artist.
const fix = { "yt:Umqb9KENgmk": ["Tum Hi Ho", "Arijit Singh"], "yt:T94PHkuydcw": ["Kun Faya Kun", "A.R. Rahman"], "yt:5Eqb_-j3FDA": ["Pasoori", "Ali Sethi x Shae Gill"], "yt:BddP6PYo2gs": ["Kesariya", "Arijit Singh"], "yt:9bZkp7q19f0": ["Gangnam Style", "PSY"] };
async function add(line, make) {
  const i = line.indexOf(" "), key = line.slice(0, i), tags = line.slice(i + 1);
  const url = make.url(key);
  const r = await fetch(make.oembed + encodeURIComponent(url));
  if (!r.ok) return console.log("skip", key, r.status);
  const j = await r.json(), t = make.parse(j, key);
  if (!t) return console.log("skip", key, "unparsed");
  if (fix[t.id]) [t.title, t.artist] = fix[t.id];
  console.log("ok  ", t.id, "|", t.artist, "|", t.title);
  return (`(${[t.id, t.id.slice(0, 2), t.title, t.artist, t.art, tags, url].map(q).join(",")},0,50,0)`);
}
const jobs = [];
for (const l of yt) jobs.push(add(l, { oembed: "https://www.youtube.com/oembed?format=json&url=", url: (k) => `https://www.youtube.com/watch?v=${k}`,
  parse: (j, k) => { const { title, artist } = splitTitle(j.title, j.author_name); return { id: "yt:" + k, title, artist, art: `https://i.ytimg.com/vi/${k}/hqdefault.jpg` }; } }));
for (const l of sc) jobs.push(add(l, { oembed: "https://soundcloud.com/oembed?format=json&url=", url: (k) => `https://soundcloud.com/${k}`,
  parse: (j) => { const id = /tracks(?:%2F|\/)(?:soundcloud%3Atracks%3A|soundcloud%253Atracks%253A)?(\d+)/.exec(j.html)?.[1]; return id && { id: "sc:" + id, title: j.title.replace(/ by [^]*$/, ""), artist: j.author_name.replace(/^"|"$/g, ""), art: j.thumbnail_url }; } }));
const rows = (await Promise.all(jobs)).filter(Boolean);
writeFileSync("migrations/0002_starter.sql", `INSERT OR IGNORE INTO tracks (id,source,title,artist,art,tags,url,duration_ms,popularity,updated) VALUES\n${rows.join(",\n")};\n`);
