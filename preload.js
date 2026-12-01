'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Retire le préfixe technique d'Electron pour que les messages d'erreur restent lisibles.
const inv = (ch, ...a) => ipcRenderer.invoke(ch, ...a).catch(e => { throw new Error(String(e && e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); });
contextBridge.exposeInMainWorld('kashos', {
  controlWindow: a => inv('win:control', a),
  onWindowMaximize: cb => { ipcRenderer.on('win:max', (_e, m) => cb(!!m)); },
  getLibrary: () => inv('library:get'),
  scanGames: () => inv('library:scan'),
  launchGame: id => inv('library:launch', id),
  removeGame: id => inv('library:remove', id),
  addGame: () => inv('library:add'),
  getSettings: () => inv('settings:get'),
  updateSettings: v => inv('settings:set', v),
  listClips: () => inv('clips:list'),
  beginClip: () => inv('clips:begin'),
  writeClipChunk: bytes => inv('clips:chunk', bytes),
  finishClip: () => inv('clips:finish'),
  cancelClip: () => inv('clips:cancel'),
  openClip: id => inv('clips:open', id),
  openClipFolder: () => inv('clips:folder'),
  spotifyCurrent: () => inv('spotify:current'),
  spotifyConnect: () => inv('spotify:connect'),
  spotifyDisconnect: () => inv('spotify:disconnect'),
  onSpotifyChanged: cb => { ipcRenderer.on('spotify:changed', () => cb()); },
  openExternal: s => inv('ext:open', s)
});
