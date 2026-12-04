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
  setCover: (id, reset) => inv('library:cover', id, !!reset),
  addGame: () => inv('library:add'),
  getSettings: () => inv('settings:get'),
  updateSettings: v => inv('settings:set', v),
  listClips: () => inv('clips:list'),
  beginClip: ext => inv('clips:begin', ext),
  takeScreenshot: fmt => inv('shots:take', fmt),
  openShotFolder: () => inv('shots:folder'),
  writeClipChunk: bytes => inv('clips:chunk', bytes),
  finishClip: () => inv('clips:finish'),
  cancelClip: () => inv('clips:cancel'),
  openClip: id => inv('clips:open', id),
  openClipFolder: () => inv('clips:folder'),
  spotifyCurrent: () => inv('spotify:current'),
  spotifyConnect: clientId => inv('spotify:connect', clientId),
  spotifyDisconnect: () => inv('spotify:disconnect'),
  onLibraryChanged: cb => { ipcRenderer.on('library:changed', () => cb()); },
  onSpotifyChanged: cb => { ipcRenderer.on('spotify:changed', () => cb()); },
  openExternal: s => inv('ext:open', s),
  setMuted: m => inv('audio:mute', m),
  openMixer: () => inv('audio:mixer'),
  openSpotify: (type, id) => inv('ext:spotify', type, id)
});
