import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Cmd, type Track, current, position } from "../shared/player";
import { prefs, sleep, startEngine } from "./engine";
import { SeekString } from "./String";
import { mine, shell } from "./files";
import { watchLayout } from "./layout";
import { api, session, sync } from "./sync";

type Shelf = { id: string; title: string; tracks: Track[] };
type Playlist = { id: string; name: string; tracks: Track[] };
type Library = { likes: Track[]; blocked: string[]; playlists: Playlist[] };
type Tab = "listen" | "search" | "library";

const P: Record<string, string> = {
  play: "M7 4.5v15l12-7.5z", pause: "M7 5h3.5v14H7zM13.5 5H17v14h-3.5z", next: "M5 5v14l10-7zM16.5 5H19v14h-2.5z", prev: "M19 5v14L9 12zM5 5h2.5v14H5z",
  heart: "M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.2 4.3 4.3 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10z", more: "M6 10.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zM12 10.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3zM18 10.500a1.500 1.500 0 1 0 0 3 1.500 1.500 0 0 0 0-3z",
  video: "M4 6h16v12H4zM10.500 9.500v5l4-2.500z", shuffle: "M4 7h3.500l9 10H20m-3-3 3 3-3 3M4 17h3.500l2.500-2.800M14 9.800 16.500 7H20m-3-3 3 3-3 3", repeat: "M5 11V9a2 2 0 0 1 2-2h11m-3-3 3 3-3 3M19 13v2a2 2 0 0 1-2 2H6m3 3-3-3 3-3", close: "M6 6l12 12M18 6 6 18", down: "M6 9l6 6 6-6", up: "M6 15l6-6 6 6", device: "M4 5h11v9H4zM7 18h5M17 9h4v10h-4z", person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 20c0-3.500 3-5.500 7-5.500s7 2 7 5.500", search: "M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.500 15.500 20 20", list: "M5 7h14M5 12h14M5 17h8", tune: "M7 4v16M12 4c-4 5 4 11 0 16M17 4v16",
};
const solid = new Set(["play", "pause", "next", "prev", "more"]);
const Icon = ({ n, fill }: { n: string; fill?: boolean }) => <svg className={solid.has(n) || fill ? "ic solid" : "ic"} viewBox="0 0 24 24" aria-hidden="true"><path d={P[n]} /></svg>;
const Btn = ({ icon, label, on, className = "", ...r }: { icon: string; label: string; on?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) => <button type="button" className={`ib ${className}`} aria-label={label} title={label} aria-pressed={on} {...r}><Icon n={icon} fill={icon === "heart" && on} /></button>;

const Art = ({ t }: { t: Track }) => <img className="art" src={t.art || "/cover.svg"} alt="" loading="lazy" referrerPolicy="strict-origin-when-cross-origin" />;
/** YouTube's own app can play a song in the background for people with Premium; Saaj may not. */
const ytMusic = (t: Track) => `https://music.youtube.com/watch?v=${t.id.slice(3)}`;
const site = (t: Track) => ({ yt: "YouTube", sc: "SoundCloud", me: "Your files" })[t.source];

// Standing the phone up like a laptop opens the full player: picture above the fold, controls below it.
let folded: (table: boolean) => void = () => {};
watchLayout((f) => folded(f === "table"));

const fileButton = (some: boolean) => (shell === "iphone" ? "Add songs from Files" : !some ? "Find music on this device" : shell === "windows" ? "Change folder or rescan" : "Look for new music");
export function App() {
  const [signedIn, setSignedIn] = useState(!!session.token);
  return signedIn ? <Main /> : <Welcome done={() => setSignedIn(true)} />;
}

function Welcome({ done }: { done: () => void }) {
  const [mode, setMode] = useState<"login" | "register" | "link">("register"), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError("");
    try { const r = await api(mode === "link" ? "/link/claim" : `/${mode}`, Object.fromEntries(new FormData(e.currentTarget))); session.set(r.token, r.email); done(); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <main className="welcome">
      <div className="strings" aria-hidden="true">{[...Array(7)].map((_, i) => <i key={i} />)}</div>
      <form onSubmit={submit} key={mode}>
        <h1><img src="/mark.svg" alt="" />Saaj</h1>
        <p>{mode === "link" ? "On a device that's already signed in, open Account and choose “Link a device”." : "One queue on every device you own. Start on your phone, carry on at your desk."}</p>
        {mode === "link" ? <label>Link code<input name="code" required autoFocus autoCapitalize="characters" autoComplete="off" placeholder="ABCD-2345" /></label> : <>
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Password<input name="password" type="password" required minLength={mode === "register" ? 10 : 1} autoComplete={mode === "register" ? "new-password" : "current-password"} />{mode === "register" && <small>At least 10 characters</small>}</label></>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{mode === "link" ? "Link this device" : mode === "login" ? "Sign in" : "Create account"}</button>
        <div className="alts">{(["register", "login", "link"] as const).filter((m) => m !== mode).map((m) => <button type="button" key={m} onClick={() => { setError(""); setMode(m); }}>{m === "register" ? "Create account" : m === "login" ? "Sign in" : "Use a link code"}</button>)}</div>
      </form>
    </main>
  );
}

function Main() {
  const snap = useSyncExternalStore(sync.subscribe, sync.get), { state, devices, online } = snap, cur = current(state);
  const [tab, setTab] = useState<Tab>("listen"), [open, setOpen] = useState(false), [panel, setPanel] = useState<"devices" | "account" | null>(null), [menu, setMenu] = useState<Track | null>(null);
  const [lib, setLib] = useState<Library>({ likes: [], blocked: [], playlists: [] }), [toast, setToast] = useState(""), [blocked, setBlocked] = useState(false), [query, setQuery] = useState("");
  const yt = useRef<HTMLDivElement>(null), sc = useRef<HTMLDivElement>(null), me = useRef<HTMLDivElement>(null), engine = useRef<ReturnType<typeof startEngine> | null>(null);
  const say = useCallback((s: string) => setToast(s), []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(""), 3500); return () => clearTimeout(t); }, [toast]);
  const send = useCallback((c: Cmd) => { if (!sync.send(c)) say("You're offline. Saaj will reconnect by itself."); }, [say]);
  const refresh = useCallback(() => api<Library>("/library").then(setLib).catch((e) => say(e.message)), [say]);
  useEffect(() => { sync.start(); refresh(); mine.scan().catch((e) => say(e.message)); engine.current = startEngine({ yt: yt.current!, sc: sc.current!, me: me.current! }, setBlocked, say); return () => { engine.current?.stop(); sync.stop(); }; }, [refresh, say]);

  const here = state.activeId === sync.deviceId, player = devices.find((d) => d.id === state.activeId), showPlayer = here && !!cur && cur.source !== "me" && state.playing;
  const [mounted, setMounted] = useState(false), [bigVideo, setBigVideo] = useState(prefs.bigVideo), [compact, setCompact] = useState(false);
  useEffect(() => { if (showPlayer) setMounted(true); else if (!here || !cur || cur.source === "me") setMounted(false); }, [showPlayer, here, cur]);
  const toggle = useCallback(() => { if (blocked) engine.current?.nudge(); else send({ type: sync.snap.state.playing ? "pause" : "play" }); }, [blocked, send]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.code !== "Space" || (e.target as HTMLElement).closest("input,button,a,dialog,textarea")) return; e.preventDefault(); toggle(); };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [toggle]);

  useEffect(() => { folded = setOpen; if (document.documentElement.dataset.fold === "table") setOpen(true); return () => { folded = () => {}; }; }, []);

  // The Android back button closes the full player before it leaves the app.
  useEffect(() => { (window as any).saajBack = () => { if (document.querySelector("dialog[open]")) { document.querySelector<HTMLDialogElement>("dialog[open]")!.close(); return true; } if (open) { setOpen(false); return true; } if (compact) { setCompact(false); return true; } return false; }; }, [open, compact]);

  const play = (tracks: Track[], index = 0) => send({ type: "set", tracks, index });
  const radio = async (t: Track) => { try { const r = await api(`/radio?${new URLSearchParams({ seed: t.id, adventure: String(prefs.adventure) })}`); play([t, ...r.tracks]); } catch (e) { say((e as Error).message); } };
  const liked = (t: Track) => lib.likes.some((x) => x.id === t.id);
  const like = async (t: Track, value: number) => { try { await api("/likes", { trackId: t.id, value }); if (value < 0) say(`Saaj won't suggest ${t.title} again.`); await refresh(); } catch (e) { say((e as Error).message); } };
  const list = { play, menu: setMenu, playing: cur?.id };
  const go = (t: Tab) => { setTab(t); setOpen(false); };

  return (
    <div className={`app ${cur ? "has-song" : ""} ${open ? "stage-open" : ""} ${mounted && state.playing && cur?.source === "yt" ? "showing" : ""} ${bigVideo ? "big-video" : ""} ${compact ? "compact" : ""}`}>
      <div className="ambient" aria-hidden="true">{cur && <img key={cur.id} src={cur.art || "/cover.svg"} alt="" />}</div>
      <section className="stage" aria-label="Now playing">
        <header className="brand"><img src="/mark.svg" alt="" /><b>Saaj</b><span>{!online ? "Reconnecting…" : player && !here ? `Playing on ${player.name}` : ""}</span><Btn icon="down" label="Close player" className="only-mobile" onClick={() => setOpen(false)} /></header>
        <div className={`screen ${mounted ? "live" : ""} ${cur?.source ?? ""}`}>
          {/* Beside the video, never over it: YouTube may not be covered, and may only play while it can be seen, so hiding it pauses the song. */}
          <div className="tile-bar"><span>YouTube</span><Btn icon="video" label={bigVideo ? "Smaller video" : "Larger video"} on={bigVideo} onClick={() => { prefs.bigVideo = !bigVideo; setBigVideo(!bigVideo); }} /><Btn icon="close" label="Pause and hide video" onClick={() => send({ type: "pause" })} /></div>
          <div ref={yt} className="host" hidden={!mounted || cur?.source !== "yt"} /><div ref={sc} className="host" hidden={!mounted || cur?.source !== "sc"} /><div ref={me} hidden />
          {!mounted && (cur ? <Art t={cur} /> : <div className="empty"><Icon n="tune" /><span>Pick a song to begin</span></div>)}
        </div>
        <div className="now">
          {cur && <img className="mini-art" src={cur.art || "/cover.svg"} alt="" />}
          <button className="now-text" onClick={() => setOpen(true)} disabled={!cur}><strong>{cur?.title ?? "Nothing playing"}</strong><span>{cur?.artist ?? "Your queue is empty"}</span></button>
          {cur && <Btn icon="heart" label={liked(cur) ? "Unlike" : "Like"} on={liked(cur)} className="like" onClick={() => like(cur, liked(cur) ? 0 : 1)} />}
          <Btn icon={state.playing ? "pause" : "play"} label={state.playing ? "Pause" : "Play"} className="mini-play" disabled={!cur} onClick={toggle} />
          <Btn icon="next" label="Next song" className="mini-next" disabled={!cur} onClick={() => send({ type: "next" })} />
          <Btn icon={compact ? "down" : "up"} label={compact ? "Fewer controls" : "All controls"} aria-expanded={compact} className="mini-more" onClick={() => setCompact(!compact)} />
          {cur && <Progress />}
        </div>
        {blocked && here && <p className="hint" role="status">Your browser is waiting for a tap. Press play on the video, or <button onClick={() => engine.current?.nudge()}>start it here</button>.</p>}
        <SeekString get={() => position(sync.snap.state, sync.now())} duration={state.durationMs} playing={state.playing} onSeek={(ms) => send({ type: "seek", ms })} />
        <div className="controls glass">
          <Btn icon="shuffle" label="Shuffle what's next" disabled={!cur} onClick={() => { send({ type: "shuffle" }); say("Shuffled what's next"); }} />
          <Btn icon="prev" label="Previous" disabled={!cur} onClick={() => send({ type: "prev" })} />
          <Btn icon={state.playing ? "pause" : "play"} label={state.playing ? "Pause" : "Play"} className="big" disabled={!cur} onClick={toggle} />
          <Btn icon="next" label="Next" disabled={!cur} onClick={() => send({ type: "next" })} />
          <Btn icon="repeat" label={`Repeat: ${state.repeat}`} on={state.repeat !== "off"} className={state.repeat === "one" ? "one" : ""} onClick={() => send({ type: "repeat", mode: state.repeat === "off" ? "all" : state.repeat === "all" ? "one" : "off" })} />
        </div>
        <div className="output">
          <button className="where" onClick={() => setPanel("devices")}><Icon n="device" />{player ? (here ? "This device" : player.name) : "Choose a device"}</button>
          <input type="range" min={0} max={100} value={state.volume} aria-label="Volume" onChange={(e) => send({ type: "volume", value: Number(e.target.value) })} style={{ "--v": `${state.volume}%` } as React.CSSProperties} />
          {cur && (cur.url ? <a href={cur.url} target="_blank" rel="noopener">{site(cur)}</a> : <small>{site(cur)}</small>)}
        </div>
        <div className="queue">
          <h2>Up next</h2>
          {state.queue.slice(state.index + 1).map((t) => (
            <div className="qrow" key={t.qid}><button onClick={() => send({ type: "jump", qid: t.qid })}><Art t={t} /><span><b>{t.title}</b><small>{t.artist}</small></span></button><Btn icon="close" label={`Remove ${t.title}`} onClick={() => send({ type: "remove", qid: t.qid })} /></div>
          ))}
          {state.index + 1 >= state.queue.length && <p className="quiet">{prefs.endless ? "Saaj adds songs here as you listen." : "Nothing queued."}</p>}
        </div>
      </section>

      <div className="browse">
        <nav className="glass" aria-label="Main">
          {([["listen", "Listen", "tune"], ["search", "Search", "search"], ["library", "Library", "list"]] as const).map(([k, l, i]) => <button key={k} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}><Icon n={i} />{l}</button>)}
          <button className="acct" onClick={() => setPanel("account")}><Icon n="person" />Account</button>
        </nav>
        <main>
          {tab === "listen" && <Listen {...list} />}
          {tab === "search" && <Search refresh={refresh} {...list} q={query} setQ={setQuery} />}
          {tab === "library" && <LibraryView {...list} lib={lib} refresh={refresh} say={say} />}
        </main>
      </div>

      {panel === "devices" && <Sheet title="Play on" close={() => setPanel(null)}>
        {devices.map((d) => <button key={d.id} className={`dev ${d.id === state.activeId ? "on" : ""}`} onClick={() => { send({ type: "transfer", deviceId: d.id }); setPanel(null); }}><b>{d.name}{d.id === sync.deviceId ? " (this one)" : ""}</b><span>{d.id === state.activeId ? "Playing here" : "Move the music here"}</span></button>)}
        <p className="quiet">Open Saaj on another device with this account and it appears here, wherever it is.</p>
      </Sheet>}
      {panel === "account" && <Account close={() => setPanel(null)} say={say} />}
      {menu && <Sheet title={menu.title} close={() => setMenu(null)}>
        {([["Play next", () => { send({ type: "playNext", tracks: [menu] }); say("Plays next"); }], ["Add to queue", () => { send({ type: "add", tracks: [menu] }); say("Added to queue"); }], ["Start a mix from this", () => radio(menu)], [liked(menu) ? "Unlike" : "Like", () => like(menu, liked(menu) ? 0 : 1)], ["Don't suggest this", () => like(menu, -1)],
          ...lib.playlists.map((p) => [`Add to ${p.name}`, async () => { try { await api(`/playlists/${p.id}/tracks`, { trackId: menu.id }); say(`Added to ${p.name}`); refresh(); } catch (e) { say((e as Error).message); } }] as const)] as [string, () => void][])
          .map(([l, f]) => <button key={l} className="act" onClick={() => { f(); setMenu(null); }}>{l}</button>)}
        {menu.source === "yt" && <a className="act" href={ytMusic(menu)} target="_blank" rel="noopener" onClick={() => { if (state.playing) send({ type: "pause" }); setMenu(null); }}>Play in YouTube Music</a>}
        {menu.url && <a className="act" href={menu.url} target="_blank" rel="noopener">Open on {site(menu)}</a>}
      </Sheet>}
      <div className="toast" role="status" data-on={!!toast}>{toast}</div>
    </div>
  );
}

/** A thin line along the small player showing how far the song has got. */
function Progress() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { const draw = () => { const s = sync.snap.state; ref.current?.style.setProperty("--p", String(s.durationMs ? Math.min(1, position(s, sync.now()) / s.durationMs) : 0)); }; draw(); const t = setInterval(draw, 500); return () => clearInterval(t); }, []);
  return <i className="mini-line" ref={ref} aria-hidden="true" />;
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onClose={close} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}><div className="sheet"><header><h2>{title}</h2><Btn icon="close" label="Close" onClick={() => ref.current?.close()} /></header>{children}</div></dialog>;
}

function Account({ close, say }: { close: () => void; say: (s: string) => void }) {
  const [code, setCode] = useState(""), [endless, setEndless] = useState(prefs.endless), [carryOn, setCarryOn] = useState(prefs.carryOn), [quiet, setQuiet] = useState(prefs.incognito), [left, setLeft] = useState(sleep.left);
  return <Sheet title="Account" close={close}>
    <p className="quiet">{session.email}</p>
    <label className="field">This device's name<input defaultValue={sync.name} maxLength={40} onBlur={(e) => sync.rename(e.target.value)} /></label>
    <label className="check"><input type="checkbox" checked={endless} onChange={(e) => { prefs.endless = e.target.checked; setEndless(e.target.checked); }} />Keep playing similar songs when the queue runs low</label>
    <label className="check"><input type="checkbox" checked={quiet} onChange={(e) => { prefs.incognito = e.target.checked; setQuiet(e.target.checked); }} />Private listening: don't remember what I play on this device</label>
    <div className="field">Sleep timer{left > 0 && `: ${left} min left`}<div className="chips">{[0, 15, 30, 45, 60].map((m) => <button key={m} aria-pressed={m ? undefined : !left} onClick={() => { sleep.set(m); setLeft(sleep.left); say(m ? `Music pauses in ${m} minutes.` : "Sleep timer is off."); }}>{m ? `${m} min` : "Off"}</button>)}</div></div>
    {(shell === "iphone" || shell === "android") && <><label className="check"><input type="checkbox" checked={carryOn} onChange={(e) => { prefs.carryOn = e.target.checked; setCarryOn(e.target.checked); }} />Carry on with my own files when I leave Saaj during an online song</label>
      <p className="quiet">YouTube doesn't let other apps play its songs off screen. Your own files keep playing with the screen locked or another app open. For a YouTube song, choose “Play in YouTube Music” from its menu.</p></>}
    {code ? <div className="code"><output>{code}</output><p className="quiet">Enter this on the new device within 5 minutes. It works once, and it signs that device in to your account.</p></div>
      : <button className="primary" onClick={() => api("/link/create", {}).then((r) => setCode(r.code)).catch((e) => say(e.message))}>Link a device</button>}
    <button className="act" onClick={async () => { await api("/logout", {}).catch(() => {}); session.clear(); location.reload(); }}>Sign out</button>
  </Sheet>;
}

type ListProps = { play: (t: Track[], i?: number) => void; menu: (t: Track) => void; playing?: string };
const Rows = ({ tracks, play, menu, playing, extra }: ListProps & { tracks: Track[]; extra?: (t: Track) => ReactNode }) => (
  <ul className="rows">{tracks.map((t, i) => <li key={t.id} className={t.id === playing ? "on" : ""}><button className="row" onClick={() => play(tracks, i)}><Art t={t} /><span><b>{t.title}</b><small>{t.artist}{t.why ? <em>{t.why}</em> : null}</small></span></button>{extra?.(t)}<Btn icon="more" label={`More for ${t.title}`} onClick={() => menu(t)} /></li>)}</ul>
);

function Listen(p: ListProps) {
  const [adv, setAdv] = useState(prefs.adventure), [data, setData] = useState<{ shelves: Shelf[]; learned: number } | null>(null), [error, setError] = useState("");
  const load = useCallback((a: number) => { setError(""); api(`/home?adventure=${a}`).then(setData).catch((e) => setError(e.message)); }, []);
  useEffect(() => load(prefs.adventure), [load]);
  const commit = () => { if (adv !== prefs.adventure) { prefs.adventure = adv; load(adv); } };
  const [mix, ...rest] = data?.shelves ?? [];
  return <>
    <header className="top">
      <h1>{mix?.title ?? "Your mix"}</h1>
      <label className="tuner"><span>Familiar</span><input type="range" min={0} max={100} value={adv} aria-label="How adventurous suggestions are" style={{ "--v": `${adv}%` } as React.CSSProperties} onChange={(e) => setAdv(Number(e.target.value))} onPointerUp={commit} onKeyUp={commit} /><span>New</span></label>
    </header>
    {error && <p className="error" role="alert">{error} <button onClick={() => load(adv)}>Try again</button></p>}
    {!data && !error && <div className="weave ghost">{[...Array(9)].map((_, i) => <div key={i} />)}</div>}
    {mix && <><div className="weave">{mix.tracks.slice(0, 9).map((t, i) => <button key={t.id} className={t.id === p.playing ? "on" : ""} onClick={() => p.play(mix.tracks, i)}><Art t={t} /><span><b>{t.title}</b><small>{t.artist}</small></span></button>)}</div>
      {data!.learned < 5 && <p className="quiet">These are popular picks for now. Saaj learns from what you finish, skip and like.</p>}</>}
    {rest.map((s) => <section key={s.id} className="shelf"><h2>{s.title}</h2><Rows {...p} tracks={s.tracks} /></section>)}
  </>;
}

type Service = { on: boolean; tracks: Track[]; problem?: string };
type Live = { q: string; youtube: Service; soundcloud: Service; saved?: boolean };
type Here = { q: string; tracks: Track[]; playlist?: { name: string; more: boolean } };
/** Shows songs already in Saaj at once, then YouTube and SoundCloud as soon as typing stops or Enter is pressed. */
function Search({ q, setQ, refresh, ...p }: ListProps & { q: string; setQ: (s: string) => void; refresh: () => void }) {
  const [local, setLocal] = useState<Here | null>(null), [kept, setKept] = useState(""), [live, setLive] = useState<Live | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const text = q.trim(), link = /^https:\/\//i.test(text), latest = useRef(""), asked = useRef("");
  latest.current = text;
  const go = (s: string, all = false) => {
    if (s.length < 2 || (asked.current === s && !all)) return;
    asked.current = s; setBusy(true); setError("");
    const mineNow = () => latest.current === s;
    api(`/search?live=${all ? "all" : 1}&q=${encodeURIComponent(s)}`).then((r) => mineNow() && setLive({ q: s, ...r })).catch((e) => { if (mineNow()) { setError(e.message); asked.current = ""; } }).finally(() => mineNow() && setBusy(false));
  };
  useEffect(() => {
    setError("");
    if (!text) { setLocal(null); setLive(null); setBusy(false); asked.current = ""; return; }
    if (asked.current !== text) asked.current = "";
    setBusy(live?.q !== text);
    const a = setTimeout(() => api(`/search?q=${encodeURIComponent(text)}`).then((r) => { if (latest.current === text) { setLocal({ q: text, tracks: r.tracks, playlist: r.playlist }); if (link) setBusy(false); } }).catch((e) => latest.current === text && setError(e.message)), link ? 0 : 200);
    // YouTube allows few searches a day, so wait for a real pause instead of asking on every letter.
    const b = link ? 0 : setTimeout(() => (live?.q === text ? setBusy(false) : go(text)), 900);
    return () => { clearTimeout(a); clearTimeout(b); };
  }, [text]);
  const now = live?.q === text && !link ? live : null, seen = new Set(now ? [...now.youtube.tracks, ...now.soundcloud.tracks].map((t) => t.id) : []);
  const here = (local?.tracks ?? []).filter((t) => !seen.has(t.id)), own = here.filter((t) => t.source === "me"), rest = here.filter((t) => t.source !== "me");
  const part = (title: string, tracks: Track[]) => tracks.length > 0 && <section className="shelf found"><h2>{title}</h2><Rows {...p} tracks={tracks} /></section>;
  const off = now ? [!now.youtube.on && "YouTube", !now.soundcloud.on && "SoundCloud"].filter(Boolean) : [];
  return <>
    <header className="top"><h1>Search</h1></header>
    <form role="search" onSubmit={(e) => { e.preventDefault(); if (!link) go(text); (document.activeElement as HTMLElement | null)?.blur(); }}>
      <input className="searchbox" type="search" enterKeyHint="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Song, artist, or a YouTube or SoundCloud link" aria-label="Search songs" />
    </form>
    <div aria-live="polite">
      {error && <p className="error" role="alert">{error}</p>}
      {busy && text.length > 1 && <p className="quiet">{link ? "Opening that link…" : "Searching…"}</p>}
      {now && [now.youtube.problem, now.soundcloud.problem].map((x) => x && <p className="quiet" key={x}>{x}</p>)}
      {off.length > 0 && <p className="quiet">{off.join(" and ")} search isn't switched on for this server yet, so only songs already in Saaj show. Pasted links work.</p>}
      {!busy && !error && text && !here.length && !seen.size && (link || now) && <p className="quiet">{link ? "That link didn't lead to a song." : "No songs found. Try fewer words, or paste a link."}</p>}
    </div>
    {link && local?.q === text && local.playlist && <div className="bar pair"><button className="primary" onClick={() => p.play(here)}>Play all</button><button className="act" disabled={kept === text} onClick={() => { setKept(text); api("/playlists", { name: local.playlist!.name, trackIds: here.map((t) => t.id) }).then(refresh).catch((e) => { setKept(""); setError(e.message); }); }}>{kept === text ? "Saved in your library" : "Save as playlist"}</button></div>}
    {link && local?.q === text && local.playlist?.more && <p className="quiet">Here are the first {here.length} songs. Saaj is collecting the rest, and they'll show up in search.</p>}
    {part("Your files", own)}
    {now && part("YouTube", now.youtube.tracks)}
    {now && part("SoundCloud", now.soundcloud.tracks)}
    {part(link ? local?.playlist?.name ?? "From your link" : seen.size ? "Also in Saaj" : "Songs", rest)}
    {now?.saved && <div className="bar pair"><button className="act" onClick={() => go(text, true)}>Search all of YouTube</button></div>}
  </>;
}

function LibraryView({ lib, refresh, say, ...p }: ListProps & { lib: Library; refresh: () => void; say: (s: string) => void }) {
  const own = useSyncExternalStore(mine.subscribe, mine.get), files = (ask: boolean) => mine.scan(ask).catch((e) => say(e.message));
  const [sel, setSel] = useState("likes"), my = sel === "mine", pl = lib.playlists.find((x) => x.id === sel), tracks = my ? own.tracks : pl?.tracks ?? lib.likes;
  const run = (f: Promise<unknown>) => f.then(refresh).catch((e) => say(e.message));
  return <>
    <header className="top"><h1>Library</h1></header>
    <div className="chips"><button aria-pressed={!pl && !my} onClick={() => setSel("likes")}>Liked songs</button><button aria-pressed={my} onClick={() => setSel("mine")}>My files</button>{lib.playlists.map((x) => <button key={x.id} aria-pressed={x.id === sel} onClick={() => setSel(x.id)}>{x.name}</button>)}</div>
    {my ? <div className="bar">{own.supported ? <button className="act" disabled={own.busy} onClick={() => files(true)}>{own.busy ? "Looking for music…" : fileButton(own.tracks.length > 0)}</button> : <p className="quiet">Open the Saaj app on your phone or Windows PC to play music stored there. Your files stay on that device.</p>}</div> :
    <form className="newlist" onSubmit={(e) => { e.preventDefault(); const f = e.currentTarget, name = String(new FormData(f).get("name")); f.reset(); run(api("/playlists", { name }).then((r) => setSel(r.id))); }}><input name="name" required maxLength={80} placeholder="New playlist name" aria-label="New playlist name" /><button>Create</button></form>}
    {tracks.length ? <><div className="bar"><button className="primary" onClick={() => p.play(tracks)}>Play all</button></div><Rows {...p} tracks={tracks} extra={pl && ((t) => <Btn icon="close" label={`Remove ${t.title}`} onClick={() => run(api(`/playlists/${pl.id}/tracks/${t.id}`, undefined, "DELETE"))} />)} /></> : (!my || own.supported) && <p className="quiet">{my ? (own.allowed ? "No music found yet. These songs keep playing in the background and in the car." : "Saaj needs your permission to see music on this device.") : pl ? "Add songs with the ⋯ button next to any track." : "Tap the heart on a song and it lands here."}</p>}
    {pl && <button className="danger" onClick={() => { if (confirm(`Delete the playlist “${pl.name}”?`)) { setSel("likes"); run(api(`/playlists/${pl.id}`, undefined, "DELETE")); } }}>Delete playlist</button>}
  </>;
}
