const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("saajShell", "windows");
contextBridge.exposeInMainWorld("saajDesktop", { list: () => ipcRenderer.invoke("files:list"), pick: () => ipcRenderer.invoke("files:pick") });
contextBridge.exposeInMainWorld("saajConnect", (s) => ipcRenderer.invoke("server:set", s));
