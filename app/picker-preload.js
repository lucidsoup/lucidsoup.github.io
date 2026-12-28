/* The only two things the "Share your screen" window can do: get the list, give the answer. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('picker', {
    ready: show => { ipcRenderer.once('sources', (e, d) => show(d)); ipcRenderer.send('ready'); },
    pick: (id, sound) => ipcRenderer.send('picked', id ? { id: String(id), sound: sound === true } : null),
});
