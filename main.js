'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, session, desktopCapturer, safeStorage, globalShortcut, nativeImage, screen, Tray, Menu } = require('electron');
const path = require('path'), fs = require('fs'), http = require('http'), crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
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
/* ---------- Mode flottant (petite fenêtre toujours visible) + icône dans la zone de notification ---------- */
let floating = false, savedBounds = null, tray = null;
function setFloating(on) {
  if (!win || win.isDestroyed()) return false;
  on = !!on;
  if (on === floating) return floating;
  if (on) {
    savedBounds = { bounds: win.getBounds(), max: win.isMaximized() };
    if (savedBounds.max) win.unmaximize();
    const wa = screen.getDisplayMatching(win.getBounds()).workArea, w = Math.min(560, wa.width), h = Math.min(760, wa.height);
    win.setMinimumSize(380, 420);
    win.setBounds({ x: wa.x + wa.width - w - 12, y: wa.y + wa.height - h - 12, width: w, height: h });
    win.setAlwaysOnTop(true, 'floating');
  } else {
    win.setAlwaysOnTop(false);
    win.setMinimumSize(960, 620);
    if (savedBounds) { win.setBounds(savedBounds.bounds); if (savedBounds.max) win.maximize(); }
    savedBounds = null;
  }
  floating = on; send('win:float', on);
  return floating;
}
let pinned = false;
on('win:float', on => setFloating(on));
on('win:pin', on => { pinned = !!on; if (win && !win.isDestroyed()) win.setAlwaysOnTop(floating || pinned, floating || pinned ? 'floating' : 'normal'); return pinned; });
function toggleFromTray() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isVisible() && win.isFocused()) win.hide(); else { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
}
function setupTray() {
  if (tray) return;
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
    tray = new Tray(img.isEmpty() ? img : img.resize({ width: 16, height: 16 }));
    tray.setToolTip('KASH OS');
    tray.on('click', toggleFromTray);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Ouvrir / masquer KASH OS', click: toggleFromTray },
      { label: 'Mode flottant', type: 'checkbox', checked: false, click: item => { if (!win || win.isDestroyed()) createWindow(); else { win.show(); setFloating(item.checked); } } },
      { type: 'separator' },
      { label: 'Quitter', click: () => app.quit() }
    ]));
  } catch { tray = null; }
}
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
const stripEd = n => normName(String(n).replace(/\b(remastered|definitive edition|enhanced edition|game of the year( edition)?|goty|complete edition|deluxe edition|standard edition|edition|the)\b/gi, ''));
async function steamLookup(name) {
  const r = await fetch('https://store.steampowered.com/api/storesearch/?' + new URLSearchParams({ term: name, l: 'english', cc: 'FR' }), { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error('http ' + r.status);
  const d = await r.json(), want = normName(name), wantS = stripEd(name);
  const items = (d.items || []).filter(i => i && /^\d+$/.test(String(i.id)));
  let hit = items.find(i => normName(i.name) === want) || items.find(i => stripEd(i.name) === wantS && wantS.length >= 4);
  if (!hit && wantS.length >= 6) hit = items.find(i => { const n = stripEd(i.name); return n.startsWith(wantS) || wantS.startsWith(n) && n.length >= 6; });
  return hit ? String(hit.id) : '';
}
async function enrichCovers() {
  if (enriching) return; enriching = true;
  try {
    const week = 7 * 24 * 3600 * 1000, l = lib(); let changed = false;
    for (const g of l.games.slice()) {
      if (g.kind === 'steam' || g.customCover || g.cover || g.webCover) continue;
      if (g.webTried && g.webV === 2 && Date.now() - g.webTried < week) continue;
      try { const id = await steamLookup(g.name); g.webTried = Date.now(); g.webV = 2; if (id) { g.webCover = id; changed = true; } }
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
    g.lastPlayed = o?.lastPlayed || null; g.customCover = o?.customCover; g.webCover = o?.webCover; g.webTried = o?.webTried; g.webV = o?.webV;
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
  if (readJson('settings.json', {}).closeLauncher === true && ['steam', 'epic', 'riot'].includes(g.kind)) watchLauncher(g.kind).catch(() => {});
});


/* ---------- Fermer le launcher quand le jeu se ferme (option) ---------- */
const LAUNCHER_PROCS = {
  steam: ['steam.exe', 'steamwebhelper.exe', 'steamservice.exe'],
  epic: ['EpicGamesLauncher.exe', 'EpicWebHelper.exe', 'EOSOverlayRenderer-Win64-Shipping.exe'],
  riot: ['RiotClientServices.exe', 'RiotClientUx.exe', 'RiotClientUxRender.exe', 'RiotClientCrashHandler.exe']
};
const WATCH_IGNORE = new Set(['steam', 'steamwebhelper', 'epicgameslauncher', 'epicwebhelper', 'riotclientservices', 'riotclientux', 'riotclientuxrender', 'explorer', 'applicationframehost', 'textinputhost', 'systemsettings', 'searchhost', 'startmenuexperiencehost', 'shellexperiencehost', 'msedge', 'chrome', 'firefox', 'cmd', 'conhost', 'powershell', 'electron', 'kash os', 'kashos', 'gamebar', 'gamebarftserver', 'epicgameslauncher', 'unrealcefsubprocess', 'crashreportclient', 'eosoverlayrenderer-win64-shipping']);
function listWindowed() {
  return new Promise(res => {
    const cmd = process.env.KASH_LISTPROC ? JSON.parse(process.env.KASH_LISTPROC) : ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', 'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.ProcessName }'];
    execFile(cmd[0], cmd.slice(1), { timeout: 15000, windowsHide: true, maxBuffer: 1 << 20 }, (err, out) => res(err ? null : String(out).split(/\r?\n/).map(x => x.trim().toLowerCase()).filter(Boolean)));
  });
}
function killImage(name) { execFile(process.env.KASH_TASKKILL || 'taskkill', ['/F', '/IM', name], { windowsHide: true }, () => {}); }
let launcherWatch = null;
async function watchLauncher(kind, opts = {}) {
  const procs = LAUNCHER_PROCS[kind]; if (!procs) return;
  if (launcherWatch) launcherWatch.cancel = true;
  const me = launcherWatch = { cancel: false };
  const tick = opts.tick || 4000, findFor = opts.findFor || 5 * 60 * 1000, goneNeeded = opts.goneNeeded || 2;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const before = new Set((await listWindowed()) || []);
  const t0 = Date.now(); let game = null, gone = 0;
  while (!me.cancel) {
    await sleep(tick);
    const now = await listWindowed(); if (!now) continue;
    if (!game) {
      const fresh = now.filter(n => !before.has(n) && !WATCH_IGNORE.has(n));
      if (fresh.length) game = new Set(fresh);
      else if (Date.now() - t0 > findFor) break;
      continue;
    }
    const alive = now.some(n => game.has(n));
    gone = alive ? 0 : gone + 1;
    if (gone >= goneNeeded) { procs.forEach(killImage); break; }
  }
  if (launcherWatch === me) launcherWatch = null;
}

/* ---------- Réglages ---------- */
const HOTKEYS = ['F8', 'F9', 'F10', 'Ctrl+Shift+R', 'Ctrl+Alt+R', 'Alt+F9', 'none'];
const REPLAY_HOTKEYS = ['F7', 'F6', 'Ctrl+Shift+S', 'Alt+F7', 'none'];
const MAX_REPLAY = 1200; // 20 minutes
function applyHotkeys(clipAccel, replayAccel) {
  globalShortcut.unregisterAll();
  const reg = (accel, fn) => {
    if (!accel || accel === 'none') return true;
    try {
      // Le « true » simule un geste de l'utilisateur : nécessaire pour lancer la capture d'écran.
      return globalShortcut.register(accel.replace(/^Ctrl/, 'CommandOrControl'), () => {
        if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`window.${fn} && window.${fn}()`, true).catch(() => {});
      });
    } catch { return false; }
  };
  const a = reg(clipAccel, '__kashHotkey');
  const b = replayAccel === clipAccel && clipAccel !== 'none' ? false : reg(replayAccel, '__kashReplaySave');
  return a && b;
}
const applySavedHotkeys = s => applyHotkeys(s.clipHotkey === undefined ? 'F9' : s.clipHotkey, s.replayHotkey === undefined ? 'F7' : s.replayHotkey);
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
  if (REPLAY_HOTKEYS.includes(v.replayHotkey)) s.replayHotkey = v.replayHotkey;
  if (Number.isInteger(Number(v.replaySeconds)) && v.replaySeconds !== '' && v.replaySeconds !== null && Number(v.replaySeconds) >= 0 && Number(v.replaySeconds) <= MAX_REPLAY && (Number(v.replaySeconds) === 0 || Number(v.replaySeconds) >= 5)) s.replaySeconds = Number(v.replaySeconds);
  if (typeof v.replayOn === 'boolean') s.replayOn = v.replayOn;
  if (typeof v.closeLauncher === 'boolean') s.closeLauncher = v.closeLauncher;
  txt('spotifyClientId', /^[a-f0-9]{32}$/i); txt('discordClientId', /^\d{17,20}$/);
  txt('supabaseUrl', /^https:\/\/[^/\s]+\.supabase\.co$/i); txt('supabaseKey', /^[\w.-]{10,400}$/);
  writeJson('settings.json', s);
  return { ...s, hotkeyOk: applySavedHotkeys(s) };
});

/* ---------- Clips ---------- */
const clipsDir = () => path.join(app.getPath('videos'), 'Kash OS Clips');
const clipName = id => { const n = path.basename(String(id)); if (!/^clip-[\w-]+\.(webm|mp4)$/.test(n)) throw new Error('Clip invalide.'); return n; };
function newClipName(ext) {
  const stamp = 'clip-' + new Date().toISOString().replace(/[:.]/g, '-');
  let name = stamp + '.' + ext, n = 1;
  while (fs.existsSync(path.join(clipsDir(), name))) name = `${stamp}-${n++}.${ext}`; // jamais d'écrasement
  return name;
}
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
  const name = newClipName(ext), file = path.join(clipsDir(), name);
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

/* ---------- Montage (ffmpeg embarqué) ---------- */
function ffmpegBin() {
  if (process.env.KASH_FFMPEG) return process.env.KASH_FFMPEG;
  try { let p = require('ffmpeg-static'); if (p) { p = p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); if (fs.existsSync(p)) return p; } } catch {}
  return null;
}
const runFfmpeg = args => new Promise((resolve, reject) => {
  const bin = ffmpegBin();
  if (!bin) return reject(new Error('Le moteur de montage n’est pas disponible dans cette installation.'));
  execFile(bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { timeout: 20 * 60 * 1000, windowsHide: true, maxBuffer: 1 << 20 },
    (e, _o, err) => e ? reject(new Error('Montage impossible : ' + (String(err || e.message).trim().split('\n').pop() || 'erreur inconnue'))) : resolve());
});
const ENCODE = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'];
const VERTICAL = "crop='min(iw,ih*9/16)':ih,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920";
on('clips:url', id => pathToFileURL(path.join(clipsDir(), clipName(id))).href);
on('clips:delete', id => {
  const name = clipName(id);
  try { fs.unlinkSync(path.join(clipsDir(), name)); } catch {}
  const meta = readJson('clips.json', {}); delete meta[name]; writeJson('clips.json', meta);
});
on('clips:trim', async (id, opts) => {
  const name = clipName(id), inp = path.join(clipsDir(), name);
  if (!fs.existsSync(inp)) throw new Error('Clip introuvable.');
  const o = opts && typeof opts === 'object' ? opts : {};
  const start = Math.max(0, Number(o.start) || 0), end = Number(o.end), dur = end - start;
  if (!Number.isFinite(end) || !(dur >= 0.3)) throw new Error('Choisis une portion d’au moins 0,3 seconde.');
  const outName = newClipName('mp4'), out = path.join(clipsDir(), outName);
  await runFfmpeg(['-ss', String(start), '-i', inp, '-t', String(dur), ...(o.vertical ? ['-vf', VERTICAL] : []), ...ENCODE, ...(o.mute ? ['-an'] : ['-c:a', 'aac', '-b:a', '160k']), '-movflags', '+faststart', '-f', 'mp4', out + '.part']);
  fs.renameSync(out + '.part', out);
  const secs = Math.max(1, Math.round(dur)), meta = readJson('clips.json', {}), st = fs.statSync(out);
  meta[outName] = secs; writeJson('clips.json', meta);
  return { id: outName, date: st.mtimeMs, size: st.size, seconds: secs };
});

/* ---------- Replay instantané : deux fichiers temporaires qui tournent, le plus ancien est copié dans les clips ---------- */
const replayDir = () => path.join(app.getPath('temp'), 'kashos-replay');
const rpFile = i => path.join(replayDir(), `replay-${i}.part`);
const rp = [null, null], rpExt = ['mp4', 'mp4'];
const rpSlot = i => (i === 1 ? 1 : 0);
function replayCloseAll() { for (let i = 0; i < 2; i++) { try { rp[i]?.destroy(); } catch {} rp[i] = null; } }
function replayWipe() { replayCloseAll(); try { fs.rmSync(replayDir(), { recursive: true, force: true }); } catch {} }
on('replay:reset', (i, ext) => {
  i = rpSlot(i); try { rp[i]?.destroy(); } catch {}
  fs.mkdirSync(replayDir(), { recursive: true });
  rpExt[i] = ext === 'webm' ? 'webm' : 'mp4';
  rp[i] = fs.createWriteStream(rpFile(i));
});
on('replay:chunk', (i, bytes) => new Promise((resolve, reject) => {
  const s = rp[rpSlot(i)];
  if (!s) return reject(new Error('Replay arrêté.'));
  s.write(Buffer.from(bytes), e => e ? reject(e) : resolve());
}));
on('replay:save', (i, seconds, keep) => new Promise((resolve, reject) => {
  i = rpSlot(i); const s = rp[i]; rp[i] = null;
  if (!s) return reject(new Error('Aucun replay à sauvegarder.'));
  s.end(async () => {
    try {
      fs.mkdirSync(clipsDir(), { recursive: true });
      const age = Number(seconds) || 0, want = Number(keep) || 0, meta = readJson('clips.json', {});
      let name, dest, secs = Math.max(1, Math.round(age));
      // Durée exacte : on ne garde que les N dernières secondes (si le moteur de montage est là).
      if (want > 0 && age > want + 1 && ffmpegBin()) {
        name = newClipName('mp4'); dest = path.join(clipsDir(), name);
        try {
          await runFfmpeg(['-ss', String(Math.max(0, age - want)), '-i', rpFile(i), ...ENCODE, '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-f', 'mp4', dest + '.part']);
          fs.renameSync(dest + '.part', dest); secs = Math.round(want);
        } catch { try { fs.unlinkSync(dest + '.part'); } catch {} name = null; }
      }
      if (!name) { name = newClipName(rpExt[i]); dest = path.join(clipsDir(), name); fs.copyFileSync(rpFile(i), dest); }
      const st = fs.statSync(dest);
      meta[name] = secs; writeJson('clips.json', meta);
      resolve({ id: name, date: st.mtimeMs, size: st.size, seconds: secs });
    } catch (e) { reject(e); }
  });
}));
on('replay:clear', () => { replayWipe(); });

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
/* ---------- Volume de l'application (Windows : volume de KASH OS dans le mélangeur, via l'API audio du système) ---------- */
const VOL_SCRIPT = "$ErrorActionPreference = 'Stop'\r\n$src = @'\r\nusing System;\r\nusing System.Runtime.InteropServices;\r\n[Guid(\"A95664D2-9614-4F35-A746-DE8DB63617E6\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface IMMDeviceEnumerator { int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }\r\n[Guid(\"D666063F-1587-4E43-81F1-B948E807363F\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface IMMDevice { int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface); }\r\n[Guid(\"77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface IAudioSessionManager2 { int GetAudioSessionControl(IntPtr a, int b, out IntPtr c); int GetSimpleAudioVolume(IntPtr a, int b, out IntPtr c); int GetSessionEnumerator(out IAudioSessionEnumerator e); }\r\n[Guid(\"E2F5BB11-0570-40CA-ACDD-3AA01277DEE8\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface IAudioSessionEnumerator { int GetCount(out int count); int GetSession(int index, out IAudioSessionControl2 session); }\r\n[Guid(\"BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface IAudioSessionControl2 {\r\n  int N1(); int N2(); int N3(); int N4(); int N5(); int N6(); int N7(); int N8(); int N9();\r\n  int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);\r\n  int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);\r\n  int GetProcessId(out uint pid);\r\n  int IsSystemSoundsSession();\r\n  int SetDuckingPreference(bool optOut);\r\n}\r\n[Guid(\"87CE5498-68D6-44E5-9215-6DA47EF883D8\"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]\r\ninterface ISimpleAudioVolume { int SetMasterVolume(float level, ref Guid ctx); int GetMasterVolume(out float level); int SetMute(bool mute, ref Guid ctx); int GetMute(out bool mute); }\r\npublic static class KashVol {\r\n  public static int Set(int[] pids, float level) {\r\n    IMMDeviceEnumerator en = (IMMDeviceEnumerator)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(\"BCDE0395-E52F-467C-8E3D-C4579291692E\")));\r\n    IMMDevice dev; en.GetDefaultAudioEndpoint(0, 1, out dev);\r\n    object o; Guid iid = new Guid(\"77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F\");\r\n    dev.Activate(ref iid, 23, IntPtr.Zero, out o);\r\n    IAudioSessionManager2 mgr = (IAudioSessionManager2)o;\r\n    IAudioSessionEnumerator se; mgr.GetSessionEnumerator(out se);\r\n    int count; se.GetCount(out count); int hit = 0;\r\n    for (int i = 0; i < count; i++) {\r\n      IAudioSessionControl2 c; se.GetSession(i, out c);\r\n      uint pid; c.GetProcessId(out pid);\r\n      if (Array.IndexOf(pids, (int)pid) >= 0) { ISimpleAudioVolume v = (ISimpleAudioVolume)c; Guid g = Guid.Empty; v.SetMasterVolume(level, ref g); hit++; }\r\n    }\r\n    return hit;\r\n  }\r\n}\r\n'@\r\ntry { Add-Type -TypeDefinition $src } catch { [Console]::Out.WriteLine('ERR compile: ' + $_.Exception.Message.Replace(\"`r\",' ').Replace(\"`n\",' ')); exit 2 }\r\n[Console]::Out.WriteLine('READY')\r\nwhile ($true) {\r\n  $line = [Console]::In.ReadLine()\r\n  if ($line -eq $null) { break }\r\n  try { $parts = $line.Split('|'); $pids = [int[]]($parts[0].Split(',')); $lvl = [single]::Parse($parts[1], [Globalization.CultureInfo]::InvariantCulture); $n = [KashVol]::Set($pids, $lvl); [Console]::Out.WriteLine('OK ' + $n) } catch { [Console]::Out.WriteLine('ERR ' + $_.Exception.Message.Replace(\"`r\",' ').Replace(\"`n\",' ')) }\r\n}\r\n";
let vol = null; // { child, queue:[{resolve,reject}], ready, buf }
function volStart() {
  const cmd = process.env.KASH_PS_CMD ? JSON.parse(process.env.KASH_PS_CMD) : null;
  const dir = path.join(app.getPath('userData'), 'bin'); fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'kashvol.ps1'); fs.writeFileSync(script, '\ufeff' + VOL_SCRIPT);
  const [exe, ...args] = cmd || ['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
  const v = { queue: [], ready: false, buf: '', child: spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }) };
  const fail = msg => { const q = v.queue.splice(0); q.forEach(x => x.reject(new Error(msg))); if (vol === v) vol = null; try { v.child.kill(); } catch {} };
  v.child.on('error', e => fail('PowerShell indisponible (' + e.message + ')'));
  v.child.on('exit', () => fail('Le réglage du volume s’est arrêté.'));
  v.child.stdout.on('data', d => {
    v.buf += d.toString(); let i;
    while ((i = v.buf.indexOf('\n')) >= 0) {
      const line = v.buf.slice(0, i).trim(); v.buf = v.buf.slice(i + 1);
      if (line === 'READY') { v.ready = true; continue; }
      if (line.startsWith('ERR compile')) return fail('Composant audio Windows illisible : ' + line.slice(12));
      const q = v.queue.shift(); if (!q) continue;
      if (line.startsWith('OK')) q.resolve(Number(line.slice(3)) || 0); else q.reject(new Error(line.replace(/^ERR\s*/, '') || 'erreur'));
    }
  });
  return v;
}
on('audio:volume', level => new Promise((resolve, reject) => {
  const l = Math.min(1, Math.max(0, Number(level)));
  if (!Number.isFinite(l)) return reject(new Error('Volume invalide.'));
  if (process.platform !== 'win32' && !process.env.KASH_PS_CMD) return reject(new Error('Disponible seulement sous Windows.'));
  if (!vol) { try { vol = volStart(); } catch (e) { return reject(e); } }
  const pids = [...new Set([process.pid, ...app.getAppMetrics().map(m => m.pid)])].filter(Number.isInteger);
  const v = vol;
  v.queue.push({ resolve, reject });
  v.child.stdin.write(pids.join(',') + '|' + l.toFixed(3) + '\n', e => { if (e) reject(e); });
}).then(n => ({ ok: true, sessions: n })));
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
  win.on('closed', () => { win = null; floating = false; savedBounds = null; });
  const web = win.webContents;
  web.setWindowOpenHandler(({ url }) => { if (/^https:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  web.on('will-navigate', (e, url) => { if (!url.startsWith('file://')) { e.preventDefault(); if (/^https:\/\//i.test(url)) shell.openExternal(url); } });
  // Relance automatiquement le replay s'il était activé (le « true » simule un geste de l'utilisateur).
  web.on('did-finish-load', () => setTimeout(() => {
    if (win && !win.isDestroyed()) win.webContents.executeJavaScript('window.__kashReplayAuto && window.__kashReplayAuto()', true).catch(() => {});
  }, 4000));
  win.loadFile(INDEX);
}

/* ---------- Mise à jour automatique (GitHub Releases) ---------- */
const appVer = () => { try { return app.getVersion(); } catch { return ''; } };
let updState = { state: 'idle', msg: 'Pas encore vérifié.', version: '' };
let updAu = null;
function updLog(line) { try { fs.appendFileSync(path.join(app.getPath('userData'), 'updater.log'), new Date().toISOString() + ' ' + line + '\n'); } catch {} }
function updSet(state, msg) {
  updState = { state, msg, version: appVer() }; updLog(state + ' — ' + msg);
  try { if (win && !win.isDestroyed()) win.webContents.send('upd:status', updState); } catch {}
}
function updCheck(manual) {
  if (!app.isPackaged) { updSet('dev', 'Mises à jour désactivées en mode développement.'); return; }
  if (!updAu) { updSet('error', 'Module de mise à jour introuvable.'); return; }
  if (updState.state === 'checking' || updState.state === 'downloading') return;
  updSet('checking', 'Recherche de mises à jour…');
  updAu.checkForUpdates().catch(e => updSet('error', 'Échec : ' + String((e && e.message) || e).split('\n')[0].slice(0, 200)));
}
function setupUpdater() {
  if (!app.isPackaged) return;
  try { updAu = require('electron-updater').autoUpdater; } catch (e) { updSet('error', 'electron-updater manquant : ' + e.message); return; }
  const au = updAu;
  au.autoDownload = true; au.autoInstallOnAppQuit = true;
  au.logger = { info: m => updLog('info ' + m), warn: m => updLog('warn ' + m), error: m => updLog('error ' + m), debug() {} };
  au.on('error', e => updSet('error', 'Échec : ' + String((e && e.message) || e).split('\n')[0].slice(0, 200)));
  au.on('update-not-available', () => updSet('uptodate', 'KASH OS est à jour (v' + appVer() + ').'));
  au.on('update-available', i => updSet('downloading', 'Version ' + i.version + ' trouvée, téléchargement…'));
  au.on('download-progress', p => { updState = { state: 'downloading', msg: 'Téléchargement… ' + Math.round(p.percent) + ' %', version: appVer() }; try { if (win && !win.isDestroyed()) win.webContents.send('upd:status', updState); } catch {} });
  au.on('update-downloaded', info => {
    updSet('ready', 'La version ' + info.version + ' est prête (installation au redémarrage).');
    dialog.showMessageBox(win && !win.isDestroyed() ? win : undefined, { type: 'info', buttons: ['Redémarrer maintenant', 'Plus tard'], defaultId: 0, cancelId: 1, title: 'KASH OS', message: `La version ${info.version} est prête.`, detail: 'Redémarre KASH OS pour l’installer (sinon elle s’installera à la fermeture).' })
      .then(r => { if (r.response === 0) au.quitAndInstall(); }).catch(() => {});
  });
  setTimeout(() => updCheck(false), 8000); setInterval(() => updCheck(false), 4 * 3600 * 1000);
}
on('upd:check', () => { updCheck(true); return updState; });
on('upd:state', () => ({ ...updState, version: appVer() }));
on('upd:log', () => { try { shell.showItemInFolder(path.join(app.getPath('userData'), 'updater.log')); } catch {} return true; });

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
  setupTray();
  replayWipe();
  setTimeout(enrichCovers, 3000);
  applySavedHotkeys(readJson('settings.json', {}));
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('will-quit', () => { try { tray?.destroy(); } catch {} try { vol?.child.kill(); } catch {} globalShortcut.unregisterAll(); try { replayWipe(); } catch {} });
app.on('window-all-closed', () => app.quit());
