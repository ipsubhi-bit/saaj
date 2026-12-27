import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Library } from "./library.mjs";

const here = dirname(fileURLToPath(import.meta.url)), DEFAULT = "https://saaj.ekrita-relay.workers.dev";
if (process.env.SAAJ_PROFILE) app.setPath("userData", process.env.SAAJ_PROFILE);
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required"); // lets another device start music here
protocol.registerSchemesAsPrivileged([{ scheme: "saaj-file", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);

const file = () => join(app.getPath("userData"), "saaj.json");
const conf = { get: () => { try { return JSON.parse(readFileSync(file(), "utf8")); } catch { return {}; } }, set: (p) => writeFileSync(file(), JSON.stringify({ ...conf.get(), ...p })) };
const server = () => process.env.SAAJ_URL ?? conf.get().server ?? DEFAULT;
const valid = (s) => { try { const u = new URL(s); return u.protocol === "https:" || (u.protocol === "http:" && u.hostname === "localhost") ? u.origin : null; } catch { return null; } };

let win, library;
const connect = (failed) => win.loadFile(join(here, "connect.html"), { query: { server: server(), failed: failed ? "1" : "" } });
const open = () => win.loadURL(server()).catch(() => connect(true));
const trusted = (e) => e.senderFrame === win?.webContents.mainFrame && new URL(e.senderFrame.url).origin === new URL(server()).origin;
const local = (e) => e.senderFrame === win?.webContents.mainFrame && e.senderFrame.url.startsWith("file:");

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.whenReady().then(() => {
    library = new Library(join(app.getPath("userData"), "songs.json"));
    protocol.handle("saaj-file", (r) => library.respond(r));
    ipcMain.handle("files:list", (e) => (trusted(e) && conf.get().folder ? library.scan(conf.get().folder) : []));
    ipcMain.handle("files:pick", async (e) => {
      if (!trusted(e)) return null;
      const r = await dialog.showOpenDialog(win, { title: "Choose your music folder", defaultPath: conf.get().folder ?? app.getPath("music"), properties: ["openDirectory"] });
      if (r.canceled) return null;
      conf.set({ folder: r.filePaths[0] }); return library.scan(r.filePaths[0]);
    });
    ipcMain.handle("server:set", (e, s) => { const o = local(e) && valid(String(s).trim()); if (!o) return false; conf.set({ server: o }); setImmediate(open); return true; });
    win = new BrowserWindow({ width: 1360, height: 880, minWidth: 420, minHeight: 640, backgroundColor: "#0a0c19", autoHideMenuBar: true, title: "Saaj", webPreferences: { preload: join(here, "preload.cjs"), contextIsolation: true, sandbox: true, backgroundThrottling: false } });
    win.webContents.session.setPermissionRequestHandler((_w, p, done) => done(p === "fullscreen"));
    win.webContents.setWindowOpenHandler(({ url }) => { if (url.startsWith("https://")) shell.openExternal(url); return { action: "deny" }; });
    win.webContents.on("will-navigate", (e, url) => { if (new URL(url).origin !== new URL(server()).origin) { e.preventDefault(); if (url.startsWith("https://")) shell.openExternal(url); } });
    open();
  });
  app.on("window-all-closed", () => app.quit());
}
