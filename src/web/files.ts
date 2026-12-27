import type { Track } from "../shared/player";
import { api } from "./sync";

/** What the Windows and Android apps hand over about a song on the device. */
export type DeviceFile = { key: string; title: string; artist: string; durationMs: number; genre: string; uri: string };
type Desktop = { list(): Promise<DeviceFile[]>; pick(): Promise<DeviceFile[] | null> };
type Native = { postMessage(m: string): void; onmessage: ((e: { data: string }) => void) | null };
const w = window as any;
const desktop: Desktop | undefined = w.saajDesktop, port: Native | undefined = w.saajNative;

export const shell: string | undefined = w.saajShell;
const listeners = new Set<(m: any) => void>();
if (port) port.onmessage = (e) => { const m = JSON.parse(e.data); listeners.forEach((f) => f(m)); };
export const native = port && { send: (m: object) => port.postMessage(JSON.stringify(m)), on: (f: (m: any) => void) => { listeners.add(f); return () => void listeners.delete(f); } };
const ask = (t: "list" | "pick") => new Promise<DeviceFile[] | null>((ok) => { const off = native!.on((m) => { if (m.t === "files") { off(); ok(m.files); } }); native!.send({ t }); });

export type Mine = { supported: boolean; allowed: boolean; tracks: Track[]; busy: boolean };
let state: Mine = { supported: !!(desktop || native), allowed: true, tracks: [], busy: false };
const subs = new Set<() => void>(), uris = new Map<string, string>();
const set = (p: Partial<Mine>) => { state = { ...state, ...p }; subs.forEach((f) => f()); };

export const mine = {
  get: () => state, subscribe: (f: () => void) => { subs.add(f); return () => void subs.delete(f); },
  uri: (id: string) => uris.get(id),
  /** Finds songs on this device and tells the account their titles, never the files themselves. */
  async scan(ask_ = false) {
    if (!state.supported || state.busy) return;
    set({ busy: true });
    try {
      const files = desktop ? await (ask_ ? desktop.pick() : desktop.list()) : await ask(ask_ ? "pick" : "list");
      if (!files) { if (!ask_ || native) set({ allowed: false }); return; }
      const tracks: Track[] = []; uris.clear();
      for (let i = 0; i < files.length; i += 200) {
        const part = files.slice(i, i + 200), r = await api<{ tracks: Track[] }>("/mine", { files: part.map(({ uri: _, ...f }) => f) });
        r.tracks.forEach((t, k) => { if (!uris.has(t.id)) tracks.push(t); uris.set(t.id, part[k].uri); });
      }
      set({ tracks: tracks.sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title)), allowed: true });
    } finally { set({ busy: false }); }
  },
};
