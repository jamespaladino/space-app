// Local review server. Binds to 127.0.0.1 only.
//
// Any website open in the browser can send requests to localhost, so every API
// call needs a secret token that only the page we opened knows, and the Host
// header must be ours (which stops DNS rebinding). The browser refers to items
// by id; the server never accepts a path.
import { execFile, spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyze as realAnalyze } from './analyze.js';
import { resolveSelection } from '../ui/selection.js';
import { details, thumbnail } from './preview.js';
import { removeItems } from './remove.js';
import { rules } from './rules/index.js';
import { APPEARANCES } from './settings.js';

const run = promisify(execFile);
const UI = new URL('../ui/', import.meta.url);
const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/selection.js': ['selection.js', 'text/javascript'],
  '/types.js': ['types.js', 'text/javascript'],
  '/treemap.js': ['treemap.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
};

let preview = null;
let picker = null;
export const finder = {
  thumbnail,
  details,
  reveal: (p) => run('/usr/bin/open', ['-R', p]),
  preview: async (p) => {
    preview?.kill(); // one preview window at a time, and only ever our own
    const child = spawn('/usr/bin/qlmanage', ['-p', p], { stdio: 'ignore' });
    preview = child;
    child.on('error', () => {});
    child.on('exit', () => {
      if (preview === child) preview = null;
    });
  },
  // The standard macOS folder picker. Resolves to null if cancelled.
  chooseFolder: (current) =>
    new Promise((resolve, reject) => {
      const script = `on run argv
        activate
        try
          set here to POSIX file (item 1 of argv) as alias
          return POSIX path of (choose folder with prompt "Choose a folder for Sweep to scan" default location here)
        on error number n
          if n is -128 then return ""
          return POSIX path of (choose folder with prompt "Choose a folder for Sweep to scan")
        end try
      end run`;
      picker = execFile('/usr/bin/osascript', ['-e', script, current], (err, stdout, stderr) => {
        picker = null;
        if (!err) return resolve(stdout.replace(/\n$/, '') || null);
        if (/\(-128\)/.test(stderr)) return resolve(null);
        reject(new Error('Could not open the folder picker.'));
      });
    }),
  close: () => {
    preview?.kill();
    picker?.kill();
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new HttpError(413, 'Request too large');
  }
  try {
    return JSON.parse(body || '{}');
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

export async function startServer(config, { port = config.port, dryRun = false, analyze = realAnalyze, actions = finder, trash, logFile, settings, schedule, idleMs = 0, onIdle } = {}) {
  const token = randomBytes(24).toString('hex');
  let generation = 0;
  let byId = new Map();
  let state = { status: 'starting' };
  let folder = config.folder;
  let choosing = false;
  let scanned = null; // { root, rootReal, lookup } for the list on screen
  let job = { status: 'idle' };
  let running = null;
  let stopping = false;
  let pages = 0; // open in a browser right now
  let idleTimer;

  function watchForIdle() {
    clearTimeout(idleTimer);
    if (!idleMs || pages || stopping) return;
    idleTimer = setTimeout(() => (running || choosing ? watchForIdle() : onIdle()), idleMs);
  }

  // Each page holds this request open for as long as it exists. Unlike a timer
  // in the page, that still works when the tab is in the background.
  function stayOpen(req, res) {
    pages++;
    clearTimeout(idleTimer);
    settings?.update({ lastUsed: new Date().toISOString() }).catch(() => {}); // only affects when Sweep next opens itself
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.write('open\n');
    res.on('close', () => {
      pages--;
      watchForIdle();
    });
  }

  async function rescan() {
    const gen = ++generation;
    byId = new Map();
    state = { status: 'scanning', folder, progress: { phase: 'walk', done: 0 } };
    try {
      const { scan, findings, summary } = await analyze({ ...config, folder }, (progress) => {
        if (gen !== generation) throw new Error('Superseded by a newer scan'); // stops the old walk
        state.progress = progress;
      });
      const rootReal = await realpath(scan.root);
      if (gen !== generation) return;
      const all = new Map(scan.items.map((i) => [i.path, i]));
      scanned = { root: scan.root, rootReal, lookup: (p) => all.get(p) };
      const rel = (p) => path.relative(scan.root, p);
      const describe = (f, id) => {
        byId.set(id, f);
        return {
          id, name: f.name, relPath: f.relPath, kind: f.kind, ext: f.ext, size: f.size, createdAt: f.createdAt,
          modifiedAt: f.contentModifiedAt ?? f.modifiedAt, lastUsedAt: f.activeAt || f.createdAt,
        };
      };
      const items = findings.map((f, i) => {
        return {
          ...describe(f, `${gen}-${i}`),
          verdict: f.verdict, group: f.groupRule, // Only what the page's title and columns don't already say. The log keeps every reason.
          reasons: f.matches.filter((m) => !m.ageOnly && !['empty-folder', 'screenshot'].includes(m.ruleId)).map((m) => m.reason),
          dependsOn: f.matches.filter((m) => m.dependsOn).map((m) => rel(m.dependsOn)),
        };
      });
      // Everything else, for the storage map. No rule suggested these.
      const flagged = new Set(findings.map((f) => f.path));
      const files = scan.items
        .filter((i) => i.kind !== 'folder' && !flagged.has(i.path))
        .map((i, n) => ({
          ...describe({ ...i, matches: [{ reason: 'Chosen by you on the storage map' }] }, `${gen}-f${n}`),
          verdict: null, reasons: [], dependsOn: [],
        }));
      state = {
        status: 'ready', dryRun, folder: scan.root, scannedAt: scan.scannedAt, fileCount: scan.fileCount, totalSize: scan.totalSize,
        summary, items, files, groups: rules.map(({ id, title }) => ({ id, title })),
        unreadable: scan.errors.map((e) => ({ path: rel(e.path), code: e.code })),
      };
    } catch (err) {
      if (gen === generation) state = { status: 'error', folder, message: err.message };
    }
  }

  function authorize(req) {
    const given = Buffer.from(String(req.headers['x-sweep-token'] ?? ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !timingSafeEqual(given, want)) {
      throw new HttpError(403, 'This page has expired. Open Sweep again.');
    }
  }

  async function itemFor(req) {
    const item = byId.get((await readJson(req)).id);
    if (!item) throw new HttpError(404, 'That item is from an older scan. Scan again.');
    await lstat(item.path).catch(() => {
      throw new HttpError(410, `${item.name} is no longer there. Scan again to refresh the list.`);
    });
    return item;
  }

  // Stops drawing as soon as the page moves on to another item.
  async function sendThumbnail(req, res, send) {
    const { path: file, kind } = await itemFor(req);
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const png = kind === 'folder' || kind === 'project' ? null : await actions.thumbnail(file, { signal: gone.signal });
    if (!res.destroyed) png ? send(200, 'image/png', png) : send(204, 'image/png');
  }

  const notWhileMoving = () => {
    if (running) throw new HttpError(409, 'Wait for the move to finish first.');
  };

  async function startRemoval(req) {
    const { ids } = await readJson(req);
    notWhileMoving();
    if (choosing) throw new HttpError(409, 'Close the folder picker first.');
    if (state.status !== 'ready') throw new HttpError(409, 'Wait for the scan to finish first.');
    if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Nothing selected');
    if (!ids.every((id) => byId.has(id))) throw new HttpError(409, 'This list is from an older scan. Scan again.');
    const items = resolveSelection([...state.items, ...state.files], new Set(ids)).moving.map((i) => byId.get(i.id));
    job = { status: 'running', done: 0, total: items.length };
    running = removeItems(items, {
      ...scanned, dryRun, trash, logFile,
      shouldStop: () => stopping,
      onProgress: ({ done }) => {
        job = { ...job, done };
      },
    })
      .then(
        (result) => {
          job = { status: 'done', result };
        },
        (err) => {
          job = { status: 'error', message: err.message };
        },
      )
      .finally(() => {
        running = null;
        if (!dryRun && !stopping) rescan();
      });
  }

  async function chooseFolder() {
    notWhileMoving();
    if (choosing) throw new HttpError(409, 'The folder picker is already open. It may be behind another window.');
    choosing = true;
    try {
      const picked = await actions.chooseFolder(folder);
      if (!picked) return { changed: false };
      folder = path.resolve(picked);
      rescan();
      return { changed: true };
    } finally {
      choosing = false;
    }
  }

  const readSettings = async () => ({ ...(await schedule.get()), appearance: (await settings.read()).appearance });

  const api = {
    'GET /api/state': async () => state,
    'POST /api/scan': async () => {
      notWhileMoving();
      if (state.status !== 'scanning') rescan();
    },
    'POST /api/trash': startRemoval,
    'GET /api/trash': async () => job,
    'GET /api/settings': readSettings,
    'POST /api/settings': async (req) => {
      const { every, appearance } = await readJson(req);
      if (appearance !== undefined) {
        if (!APPEARANCES.includes(appearance)) throw new HttpError(400, 'Unknown appearance');
        await settings.update({ appearance });
      }
      if (every !== undefined) await schedule.set(every);
      return readSettings();
    },
    'POST /api/choose-folder': chooseFolder,
    'POST /api/details': async (req) => actions.details((await itemFor(req)).path),
    'POST /api/reveal': async (req) => void (await actions.reveal((await itemFor(req)).path)),
    'POST /api/preview': async (req) => void (await actions.preview((await itemFor(req)).path)),
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, type, body) => {
      res.writeHead(status, {
        'Content-Type': `${type}; charset=utf-8`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      res.end(body);
    };
    try {
      if (req.headers.host !== `127.0.0.1:${server.address().port}`) throw new HttpError(403, 'Forbidden');
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && Object.hasOwn(STATIC, pathname)) {
        const [file, type] = STATIC[pathname];
        let body = await readFile(new URL(file, UI));
        if (pathname === '/' && settings) {
          // In the page from the start, so it never flashes the other colours first.
          const { appearance } = await settings.read();
          body = body.toString().replace('<html ', `<html data-appearance="${appearance}" `);
        }
        return send(200, type, body);
      }
      const handler = `${req.method} ${pathname}`;
      if (!Object.hasOwn(api, handler) && handler !== 'GET /api/page' && handler !== 'POST /api/thumbnail') throw new HttpError(404, 'Not found');
      authorize(req);
      if (handler === 'GET /api/page') return stayOpen(req, res);
      if (handler === 'POST /api/thumbnail') return await sendThumbnail(req, res, send);
      send(200, 'application/json', JSON.stringify((await api[handler](req)) ?? { ok: true }));
    } catch (err) {
      send(err.status ?? 500, 'application/json', JSON.stringify({ error: err.message }));
    }
  });

  const listen = (p) =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
  await listen(port).catch((err) => {
    if (err.code !== 'EADDRINUSE') throw err;
    return listen(0); // busy: take any free port
  });
  rescan();
  watchForIdle();

  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    token,
    // After '#', so the token is never sent in a request line or Referer.
    url: `${origin}/#${token}`,
    close: async () => {
      stopping = true;
      clearTimeout(idleTimer);
      await running; // let the move finish and be logged
      actions.close?.();
      server.closeAllConnections();
      return new Promise((r) => server.close(r));
    },
  };
}
