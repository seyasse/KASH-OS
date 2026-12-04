'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, session, desktopCapturer, safeStorage, globalShortcut, nativeImage, screen } = require('electron');
const path = require('path'), fs = require('fs'), http = require('http'), crypto = require('crypto');
const { spawn } = require('child_process');
const { scanAll } = require('./lib/scan');

const INDEX = path.join(__dirname, 'site', 'index.html');
let win = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

/* ---------- Stockage ---------- */
const dataDir = () => app.getPath('userData');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), f), 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { fs.mkdirSync(dataDir(), { recursive: true }); const p = path.join(dataDir(), f); fs.writeFileSync(p + '.tmp', JSON.stringify(v, null, 2)); fs.renameSync(p + '.tmp', p); };
const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };
const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Seule la page locale de l'application peut appeler ces fonctions.
const on = (channel, fn) => ipcMain.handle(channel, (e, ...args) => {
  if (!win || e.sender !== win.webContents || e.senderFrame !== e.sender.mainFrame) throw new Error('Accès refusé.');
  return fn(...args);
});

/* ---------- Fenêtre ---------- */
on('win:control', action => {
  if (action === 'minimize') win.minimize();
  else if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
  else if (action === 'close') win.close();
});

/* ---------- Bibliothèque ---------- */
let library = null;
const lib = () => library || (library = Object.assign({ games: [], hidden: [] }, readJson('library.json', {})));
const saveLib = () => writeJson('library.json', library);
const steamUrl = (id, host) => `https://${host}.steamstatic.com/steam/apps/${id}/header.jpg`;
const pub = g => ({
  id: g.id, name: g.name, source: g.source, lastPlayed: g.lastPlayed || null,
  cover: g.customCover || g.cover || (g.kind === 'steam' && /^\d+$/.test(g.ref) ? steamUrl(g.ref, 'cdn.cloudflare') : null) || (g.webCover ? steamUrl(g.webCover, 'cdn.cloudflare') : null),
  cover2: g.customCover ? null : g.cover2 || (g.kind === 'steam' && /^\d+$/.test(g.ref) ? steamUrl(g.ref, 'cdn.akamai') : null) || (g.webCover ? steamUrl(g.webCover, 'cdn.akamai') : null),
  icon: g.icon || null, custom: !!g.customCover
});
async function iconFor(exe) {
  try { if (!exe) return null; const img = await app.getFileIcon(exe, { size: 'large' }); return img.isEmpty() ? null : img.toDataURL(); } catch { return null; }
}
/* Pochettes trouvées sur internet : on cherche le jeu par son nom sur le store Steam (sans clé), correspondance exacte uniquement. */
const normName = n => String(n).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[™®©]/g, '').replace(/[^a-z0-9]+/g, '');
let enriching = false;
async function steamLookup(name) {
  const r = await fetch('https://store.steampowered.com/api/storesearch/?' + new URLSearchParams({ term: name, l: 'english', cc: 'FR' }), { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('http ' + r.status);
  const d = await r.json(), want = normName(name);
  const hit = (d.items || []).find(i => i && /^\d+$/.test(String(i.id)) && normName(i.name) === want);
  return hit ? String(hit.id) : '';
}
async function enrichCovers() {
  if (enriching) return; enriching = true;
  try {
    const week = 7 * 24 * 3600 * 1000, l = lib(); let changed = false;
    for (const g of l.games.slice()) {
      if (g.kind === 'steam' || g.customCover || g.cover || g.webCover) continue;
      if (g.webTried && Date.now() - g.webTried < week) continue;
      try { const id = await steamLookup(g.name); g.webTried = Date.now(); if (id) { g.webCover = id; changed = true; } }
      catch { break; } // pas de réseau : on réessaiera au prochain scan
      await new Promise(r => setTimeout(r, 250));
    }
    if (changed) { saveLib(); send('library:changed'); }
  } finally { enriching = false; }
}
const byName = (a, b) => a.name.localeCompare(b.name, 'fr');

on('library:get', () => lib().games.map(pub));
on('library:scan', async () => {
  const l = lib(), hidden = new Set(l.hidden), old = new Map(l.games.map(g => [g.id, g]));
  const found = scanAll().filter(g => !hidden.has(g.id));
  for (const g of found) {
    const o = old.get(g.id);
    g.lastPlayed = o?.lastPlayed || null; g.customCover = o?.customCover; g.webCover = o?.webCover; g.webTried = o?.webTried;
    g.icon = g.kind !== 'steam' ? (await iconFor(g.iconExe)) || o?.icon || null : undefined;
  }
  l.games = [...found, ...l.games.filter(g => g.kind === 'manual')].sort(byName);
  saveLib();
  enrichCovers();
  return l.games.map(pub);
});
on('library:add', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Ajouter un jeu', properties: ['openFile'], filters: [{ name: 'Programmes', extensions: ['exe', 'lnk', 'bat'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const exe = r.filePaths[0], id = 'manual-' + crypto.createHash('sha1').update(exe.toLowerCase()).digest('hex').slice(0, 12), l = lib();
  let g = l.games.find(x => x.id === id);
  if (!g) { g = { id, name: path.basename(exe, path.extname(exe)), source: 'Autre', kind: 'manual', exe, lastPlayed: null, icon: await iconFor(exe) }; l.games.push(g); l.games.sort(byName); saveLib(); enrichCovers(); }
  return pub(g);
});
on('library:remove', id => {
  const l = lib(), g = l.games.find(x => x.id === String(id));
  if (!g) return;
  l.games = l.games.filter(x => x !== g);
  if (g.kind !== 'manual') l.hidden.push(g.id); // ne revient pas au prochain scan
  saveLib();
});
on('library:cover', async (id, reset) => {
  const g = lib().games.find(x => x.id === String(id));
  if (!g) throw new Error('Jeu introuvable.');
  if (reset) { delete g.customCover; saveLib(); return pub(g); }
  const r = await dialog.showOpenDialog(win, { title: 'Choisir une image pour ce jeu', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  let img = nativeImage.createFromPath(r.filePaths[0]);
  if (img.isEmpty()) throw new Error('Image illisible.');
  const { width: w, height: h } = img.getSize(), ratio = 1.27;
  let cw = w, ch = Math.round(w / ratio);
  if (ch > h) { ch = h; cw = Math.round(h * ratio); }
  img = img.crop({ x: Math.floor((w - cw) / 2), y: Math.floor((h - ch) / 2), width: cw, height: ch });
  if (cw > 460) img = img.resize({ width: 460, quality: 'better' });
  g.customCover = 'data:image/jpeg;base64,' + img.toJPEG(85).toString('base64');
  saveLib();
  return pub(g);
});
on('library:launch', async id => {
  const g = lib().games.find(x => x.id === String(id));
  if (!g) throw new Error('Jeu introuvable.');
  if (g.kind === 'steam' && /^\d+$/.test(g.ref)) await shell.openExternal('steam://rungameid/' + g.ref);
  else if (g.kind === 'epic' && /^[\w.:%-]+$/.test(g.ref)) await shell.openExternal(`com.epicgames.launcher://apps/${encodeURIComponent(g.ref)}?action=launch&silent=true`);
  else if (g.kind === 'roblox') await shell.openExternal('roblox://');
  else if (g.kind === 'riot') {
    if (!g.exe || !fs.existsSync(g.exe)) throw new Error('Riot Client introuvable : relance un scan.');
    spawn(g.exe, ['--launch-product=' + g.ref, '--launch-patchline=live'], { detached: true, stdio: 'ignore' }).unref();
  } else if (g.kind === 'manual') {
    const err = await shell.openPath(g.exe);
    if (err) throw new Error(err);
  } else throw new Error('Type de jeu inconnu.');
  g.lastPlayed = Date.now(); saveLib();
});

/* ---------- Réglages ---------- */
const HOTKEYS = ['F8', 'F9', 'F10', 'Ctrl+Shift+R', 'Ctrl+Alt+R', 'Alt+F9', 'none'];
function applyHotkey(accel) {
  globalShortcut.unregisterAll();
  if (!accel || accel === 'none') return true;
  try {
    return globalShortcut.register(accel.replace(/^Ctrl/, 'CommandOrControl'), () => {
      // Le « true » simule un geste de l'utilisateur : nécessaire pour lancer la capture d'écran.
      if (win && !win.isDestroyed()) win.webContents.executeJavaScript('window.__kashHotkey && window.__kashHotkey()', true).catch(() => {});
    });
  } catch { return false; }
}
const CLIPFMT = ['mp4', 'webm'], SHOTFMT = ['png', 'jpeg'];
const FPS = [30, 60, 120, 144, 240], RES = [720, 1080, 1440], QUAL = ['standard', 'high', 'ultra'];
on('settings:get', () => readJson('settings.json', {}));
on('settings:set', v => {
  v = v && typeof v === 'object' ? v : {};
  const s = readJson('settings.json', {});
  if (QUAL.includes(v.quality)) s.quality = v.quality;
  if (RES.includes(Number(v.resolution))) s.resolution = Number(v.resolution);
  if (FPS.includes(Number(v.fps))) s.fps = Number(v.fps);
  const txt = (k, re) => { if (typeof v[k] === 'string' && (v[k] === '' || re.test(v[k].trim()))) s[k] = v[k].trim(); };
  if (CLIPFMT.includes(v.clipFormat)) s.clipFormat = v.clipFormat;
  if (SHOTFMT.includes(v.shotFormat)) s.shotFormat = v.shotFormat;
  if (HOTKEYS.includes(v.clipHotkey)) s.clipHotkey = v.clipHotkey;
  txt('spotifyClientId', /^[a-f0-9]{32}$/i); txt('discordClientId', /^\d{17,20}$/);
  txt('supabaseUrl', /^https:\/\/[^/\s]+\.supabase\.co$/i); txt('supabaseKey', /^[\w.-]{10,400}$/);
  writeJson('settings.json', s);
  return { ...s, hotkeyOk: applyHotkey(s.clipHotkey === undefined ? 'F9' : s.clipHotkey) };
});

/* ---------- Clips ---------- */
const clipsDir = () => path.join(app.getPath('videos'), 'Kash OS Clips');
const clipName = id => { const n = path.basename(String(id)); if (!/^clip-[\w-]+\.(webm|mp4)$/.test(n)) throw new Error('Clip invalide.'); return n; };
let clip = null;
on('clips:list', () => {
  const meta = readJson('clips.json', {});
  let files = []; try { files = fs.readdirSync(clipsDir()); } catch {}
  return files.filter(f => /^clip-[\w-]+\.(webm|mp4)$/.test(f)).map(f => {
    const st = fs.statSync(path.join(clipsDir(), f));
    return { id: f, date: st.mtimeMs, size: st.size, seconds: meta[f] || 0 };
  }).sort((a, b) => b.date - a.date);
});
on('clips:begin', ext => {
  ext = ext === 'webm' ? 'webm' : 'mp4';
  if (clip) { try { clip.stream.destroy(); } catch {} }
  fs.mkdirSync(clipsDir(), { recursive: true });
  const stamp = 'clip-' + new Date().toISOString().replace(/[:.]/g, '-');
  let name = stamp + '.' + ext, n = 1;
  while (fs.existsSync(path.join(clipsDir(), name))) name = `${stamp}-${n++}.${ext}`; // jamais d'écrasement
  const file = path.join(clipsDir(), name);
  clip = { name, file, start: Date.now(), stream: fs.createWriteStream(file) };
  clip.stream.on('error', e => { if (clip) clip.error = e; });
});
on('clips:chunk', bytes => new Promise((resolve, reject) => {
  if (!clip) return reject(new Error('Aucun enregistrement en cours.'));
  if (clip.error) return reject(clip.error);
  clip.stream.write(Buffer.from(bytes), e => e ? reject(e) : resolve());
}));
on('clips:finish', () => new Promise((resolve, reject) => {
  const c = clip; clip = null;
  if (!c) return reject(new Error('Aucun enregistrement en cours.'));
  c.stream.end(() => {
    if (c.error) return reject(c.error);
    const seconds = Math.round((Date.now() - c.start) / 1000), st = fs.statSync(c.file), meta = readJson('clips.json', {});
    meta[c.name] = seconds; writeJson('clips.json', meta);
    resolve({ id: c.name, date: st.mtimeMs, size: st.size, seconds });
  });
}));
on('clips:cancel', () => {
  const c = clip; clip = null;
  if (c) c.stream.end(() => { try { fs.unlinkSync(c.file); } catch {} });
});
on('clips:open', async id => shell.openPath(path.join(clipsDir(), clipName(id))));
on('clips:folder', async () => { fs.mkdirSync(clipsDir(), { recursive: true }); const e = await shell.openPath(clipsDir()); if (e) throw new Error(e); });

/* ---------- Captures d'écran (PNG ou JPEG uniquement) ---------- */
const shotsDir = () => path.join(app.getPath('pictures'), 'Kash OS Captures');
on('shots:take', async fmt => {
  fmt = fmt === 'jpeg' ? 'jpeg' : 'png';
  const d = screen.getPrimaryDisplay(), sf = d.scaleFactor || 1;
  const wasVisible = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  if (wasVisible) { win.minimize(); await new Promise(r => setTimeout(r, 450)); }
  let img;
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: Math.round(d.size.width * sf), height: Math.round(d.size.height * sf) } });
    const src = sources.find(x => String(x.display_id) === String(d.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error('Écran indisponible.');
    img = src.thumbnail;
  } finally { if (wasVisible && win && !win.isDestroyed()) { win.restore(); win.focus(); } }
  fs.mkdirSync(shotsDir(), { recursive: true });
  const name = 'capture-' + new Date().toISOString().replace(/[:.]/g, '-') + (fmt === 'jpeg' ? '.jpg' : '.png');
  fs.writeFileSync(path.join(shotsDir(), name), fmt === 'jpeg' ? img.toJPEG(92) : img.toPNG());
  return { name, format: fmt };
});
on('shots:folder', async () => { fs.mkdirSync(shotsDir(), { recursive: true }); const e = await shell.openPath(shotsDir()); if (e) throw new Error(e); });

/* ---------- Spotify (OAuth PKCE, sans secret) ---------- */
const SP_PORT = 48371, SP_REDIRECT = `http://127.0.0.1:${SP_PORT}/callback`;
let spServer = null, spError = '';
function spLoad() {
  const raw = readJson('spotify.json', null);
  try { if (raw?.enc && safeStorage.isEncryptionAvailable()) return JSON.parse(safeStorage.decryptString(Buffer.from(raw.enc, 'base64'))); } catch {}
  return raw?.plain || null;
}
function spSave(t) {
  if (!t) { try { fs.unlinkSync(path.join(dataDir(), 'spotify.json')); } catch {} return; }
  writeJson('spotify.json', safeStorage.isEncryptionAvailable() ? { enc: safeStorage.encryptString(JSON.stringify(t)).toString('base64') } : { plain: t });
}
let spPending = '';
const spClientId = () => spPending || spLoad()?.client || String(readJson('settings.json', {}).spotifyClientId || '');
async function spToken(params) {
  const r = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: spClientId(), ...params }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { if (d.error === 'invalid_grant') spSave(null); throw new Error('Spotify : ' + (d.error_description || d.error || r.status)); }
  const old = spLoad() || {};
  spSave({ access: d.access_token, refresh: d.refresh_token || old.refresh, expires: Date.now() + d.expires_in * 1000, client: spClientId() });
}
on('spotify:connect', async clientId => {
  spPending = /^[a-f0-9]{32}$/i.test(String(clientId || '')) ? String(clientId) : '';
  if (!/^[a-f0-9]{32}$/i.test(spClientId())) throw new Error('Spotify n’est pas encore activé sur ce site : lie ton profil Spotify dans « Mes comptes liés ».');
  if (spServer) { spServer.close(); spServer = null; }
  const verifier = b64u(crypto.randomBytes(48)), challenge = b64u(crypto.createHash('sha256').update(verifier).digest()), state = b64u(crypto.randomBytes(16));
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, SP_REDIRECT);
    if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
    const code = u.searchParams.get('state') === state ? u.searchParams.get('code') : null;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<meta charset="utf-8"><title>KASH OS</title><body style="font-family:sans-serif;background:#12081c;color:#fff;text-align:center;padding-top:20vh"><h2>${code ? 'Spotify est connecté ✦' : 'Connexion refusée'}</h2><p>Tu peux fermer cet onglet et revenir sur KASH OS.</p>`);
    srv.close(); if (spServer === srv) spServer = null;
    if (code) { spError = ''; try { await spToken({ grant_type: 'authorization_code', code, redirect_uri: SP_REDIRECT, code_verifier: verifier }); } catch (e) { spError = e.message; } }
    else spError = 'Autorisation refusée.';
    spPending = '';
    send('spotify:changed');
  });
  await new Promise((resolve, reject) => {
    srv.once('error', e => reject(new Error(e.code === 'EADDRINUSE' ? 'Le port 48371 est déjà utilisé : ferme l’autre connexion Spotify en cours.' : e.message)));
    srv.listen(SP_PORT, '127.0.0.1', resolve);
  });
  spServer = srv;
  setTimeout(() => { if (spServer === srv) { srv.close(); spServer = null; } }, 180000).unref();
  await shell.openExternal('https://accounts.spotify.com/authorize?' + new URLSearchParams({ response_type: 'code', client_id: spClientId(), scope: 'user-read-currently-playing', redirect_uri: SP_REDIRECT, state, code_challenge_method: 'S256', code_challenge: challenge }));
});
on('spotify:disconnect', () => { spSave(null); spError = ''; send('spotify:changed'); });
on('spotify:current', async () => {
  let t = spLoad();
  if (!t) return spError ? { connected: false, error: spError } : { connected: false };
  try {
    if (t.expires - 60000 < Date.now()) { await spToken({ grant_type: 'refresh_token', refresh_token: t.refresh }); t = spLoad(); }
    const r = await fetch('https://api.spotify.com/v1/me/player/currently-playing', { headers: { Authorization: 'Bearer ' + t.access } });
    if (r.status === 204) return { connected: true };
    if (r.status === 403) return { connected: true, error: 'Accès refusé : ajoute ce compte dans « User Management » de ton app Spotify.' };
    if (!r.ok) return { connected: true, error: 'Spotify indisponible (' + r.status + ')' };
    const d = await r.json();
    return { connected: true, playing: d.is_playing, title: d.item?.name, artist: d.item?.artists?.map(a => a.name).join(', ') || d.item?.show?.name, image: d.item?.album?.images?.at(-1)?.url };
  } catch (e) { return { connected: !!spLoad(), error: e.message }; }
});

/* ---------- Liens externes ---------- */
on('audio:mute', m => { if (win && !win.isDestroyed()) win.webContents.setAudioMuted(!!m); return !!(win && !win.isDestroyed() && win.webContents.isAudioMuted()); });
on('audio:mixer', async () => { try { await shell.openExternal('ms-settings:apps-volume'); } catch { await shell.openExternal('ms-settings:sound'); } });
const SP_TYPES = ['playlist', 'album', 'track', 'artist', 'show', 'episode'];
on('ext:spotify', async (type, id) => {
  if (!SP_TYPES.includes(type) || !/^[A-Za-z0-9]{10,30}$/.test(String(id))) throw new Error('Lien Spotify invalide.');
  return shell.openExternal(`spotify:${type}:${id}`).catch(() => shell.openExternal(`https://open.spotify.com/${type}/${id}`));
});
on('ext:open', async service => {
  if (service === 'spotify') return shell.openExternal('spotify:').catch(() => shell.openExternal('https://open.spotify.com/'));
  if (service === 'discordapp') return shell.openExternal('discord://');
  if (service === 'discord') return shell.openExternal('https://discord.com/app');
  throw new Error('Service inconnu.');
});

/* ---------- Démarrage ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 960, minHeight: 620, frame: false, show: false, title: 'KASH OS',
    backgroundColor: '#090b1b', icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  });
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => send('win:max', true));
  win.on('unmaximize', () => send('win:max', false));
  win.on('closed', () => { win = null; });
  const web = win.webContents;
  web.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  web.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (/^https:\/\//i.test(url)) shell.openExternal(url); } });
  win.loadFile(INDEX);
}

/* ---------- Mise à jour automatique (GitHub Releases) ---------- */
function setupUpdater() {
  if (!app.isPackaged) return;
  let au; try { au = require('electron-updater').autoUpdater; } catch { return; }
  au.autoDownload = true; au.autoInstallOnAppQuit = true;
  au.on('error', () => {});
  au.on('update-downloaded', info => {
    dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'info', buttons: ['Redémarrer maintenant', 'Plus tard'], defaultId: 0, cancelId: 1, title: 'KASH OS', message: `La version ${info.version} est prête.`, detail: 'Redémarre KASH OS pour l’installer (sinon elle s’installera à la fermeture).' })
      .then(r => { if (r.response === 0) au.quitAndInstall(); }).catch(() => {});
  });
  const check = () => au.checkForUpdates().catch(() => {});
  setTimeout(check, 8000); setInterval(check, 4 * 3600 * 1000);
}

app.whenReady().then(() => {
  // Capture d'écran : écran principal + son du système, sans fenêtre de choix.
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({ types: ['screen'] }).then(sources => {
      if (!sources[0]) return callback({});
      callback(request.audioRequested ? { video: sources[0], audio: 'loopback' } : { video: sources[0] });
    }).catch(() => callback({}));
  });
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb, details) => {
    if (permission === 'display-capture') return cb(true);
    // Micro autorisé pour les appels vocaux (jamais la caméra).
    if (permission === 'media') return cb(!!details && Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 && details.mediaTypes.every(t => t === 'audio'));
    cb(false);
  });
  createWindow();
  setupUpdater();
  setTimeout(enrichCovers, 3000);
  const hk = readJson('settings.json', {}).clipHotkey;
  applyHotkey(hk === undefined ? 'F9' : hk);
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
