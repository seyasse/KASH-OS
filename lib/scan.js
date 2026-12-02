'use strict';
/* Détection des jeux installés (Windows). Aucun accès réseau, lecture seule. */
const fs = require('fs'), path = require('path'), cp = require('child_process');

const readText = p => { try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return null; } };
const readJson = p => { try { return JSON.parse(readText(p)); } catch { return null; } };
const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };
const list = p => { try { return fs.readdirSync(p); } catch { return []; } };

// Analyse minimale du format Valve (libraryfolders.vdf, appmanifest_*.acf).
function parseVdf(text) {
  const tokens = String(text).match(/"(?:[^"\\]|\\.)*"|[{}]/g) || [];
  const unq = s => s.slice(1, -1).replace(/\\(.)/g, '$1');
  let i = 0;
  function obj() {
    const o = {};
    while (i < tokens.length) {
      const t = tokens[i++];
      if (t === '}') return o;
      if (t === '{') continue;
      const key = unq(t);
      if (tokens[i] === '{') { i++; o[key] = obj(); }
      else if (i < tokens.length) o[key] = unq(tokens[i++]);
    }
    return o;
  }
  return obj();
}

function steamRoot(o) {
  if (o.steamRoot) return o.steamRoot;
  try {
    const out = cp.execFileSync('reg', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
    const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
    if (m && isDir(m[1].trim())) return path.normalize(m[1].trim());
  } catch {}
  const pf = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return path.join(pf, 'Steam');
}

const steamCover = id => ({ cover: `https://cdn.cloudflare.steamstatic.com/steam/apps/${id}/header.jpg`, cover2: `https://cdn.akamai.steamstatic.com/steam/apps/${id}/header.jpg` });
const STEAM_SKIP_IDS = new Set(['228980', '1070560', '1391110', '1493710', '1826330', '2180100']);
const STEAM_SKIP_NAME = /^(Steamworks Common|Steam Linux Runtime|Proton|Steam Controller)/i;

function scanSteam(o) {
  const root = steamRoot(o), libs = new Set([root]);
  const vdf = readText(path.join(root, 'steamapps', 'libraryfolders.vdf'));
  if (vdf) {
    const folders = parseVdf(vdf).libraryfolders || {};
    for (const v of Object.values(folders)) { const p = typeof v === 'string' ? v : v?.path; if (p) libs.add(path.normalize(p)); }
  }
  const games = [];
  for (const lib of libs) {
    const apps = path.join(lib, 'steamapps');
    for (const f of list(apps)) {
      if (!/^appmanifest_\d+\.acf$/.test(f)) continue;
      const s = parseVdf(readText(path.join(apps, f)) || '').AppState;
      if (!s || !s.appid || !s.name) continue;
      if (STEAM_SKIP_IDS.has(s.appid) || STEAM_SKIP_NAME.test(s.name)) continue;
      if ((Number(s.StateFlags) & 4) !== 4) continue; // pas entièrement installé
      games.push({ id: 'steam-' + s.appid, name: s.name, source: 'Steam', kind: 'steam', ref: s.appid, ...steamCover(s.appid) });
    }
  }
  return games;
}

function scanEpic(o) {
  const dir = o.epicDir || path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  const games = [];
  for (const f of list(dir)) {
    if (!f.endsWith('.item')) continue;
    const m = readJson(path.join(dir, f));
    if (!m || !m.DisplayName || !m.AppName || m.bIsIncompleteInstall) continue;
    if (m.MainGameAppName && m.MainGameAppName !== m.AppName) continue; // DLC
    const ref = [m.CatalogNamespace, m.CatalogItemId, m.AppName].every(Boolean) ? `${m.CatalogNamespace}:${m.CatalogItemId}:${m.AppName}` : m.AppName;
    games.push({ id: 'epic-' + m.AppName, name: m.DisplayName, source: 'Epic Games', kind: 'epic', ref, iconExe: m.InstallLocation && m.LaunchExecutable ? path.join(m.InstallLocation, m.LaunchExecutable) : null });
  }
  return games;
}

const RIOT_PRODUCTS = { 'valorant.live': ['VALORANT', 'valorant'], 'league_of_legends.live': ['League of Legends', 'league_of_legends'], 'bacon.live': ['Legends of Runeterra', 'bacon'] };
function scanRiot(o) {
  const base = o.riotDir || path.join(process.env.ProgramData || 'C:\\ProgramData', 'Riot Games');
  const inst = readJson(path.join(base, 'RiotClientInstalls.json'));
  const client = inst && (inst.rc_default || inst.rc_live);
  if (!client || !isFile(client)) return [];
  const games = [];
  for (const [folder, [name, product]] of Object.entries(RIOT_PRODUCTS))
    if (isDir(path.join(base, 'Metadata', folder))) games.push({ id: 'riot-' + product, name, source: 'Riot Games', kind: 'riot', ref: product, exe: client, iconExe: client });
  return games;
}

function scanRoblox(o) {
  const dir = o.robloxDir || path.join(process.env.LOCALAPPDATA || '', 'Roblox', 'Versions');
  for (const v of list(dir)) if (isFile(path.join(dir, v, 'RobloxPlayerBeta.exe'))) return [{ id: 'roblox', name: 'Roblox', source: 'Roblox', kind: 'roblox', ref: '', iconExe: path.join(dir, v, 'RobloxPlayerBeta.exe') }];
  return [];
}

function scanAll(o = {}) {
  const all = [];
  for (const fn of [scanSteam, scanEpic, scanRiot, scanRoblox]) { try { all.push(...fn(o)); } catch (e) { console.warn('scan', fn.name, e.message); } }
  const seen = new Set();
  return all.filter(g => !seen.has(g.id) && seen.add(g.id)).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
}

module.exports = { scanAll, parseVdf };
