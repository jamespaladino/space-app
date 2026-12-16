// Walks the target folder and records facts about each item. Never writes to it.
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { HashCache } from './hash.js';
import { spotlightMetadata } from './metadata.js';

const SKIP = new Set(['.DS_Store', '.localized', 'Icon\r', '.Spotlight-V100', '.Trashes', '.fseventsd', '.TemporaryItems']);

// Folders that Finder presents as one file. Measured, but never itemised.
const PACKAGE_EXTS = new Set(`.app .bundle .framework .plugin .kext .pkg .mpkg .download .photoslibrary .fcpbundle
  .imovielibrary .tvlibrary .musiclibrary .rtfd .pages .numbers .key .band .logicx .sparsebundle .xcodeproj
  .xcworkspace .playground .dvdmedia .epub .sketch .lrdata .lrlibrary`.split(/\s+/));

// A folder holding one of these is a working project: removing single files from
// it would break it, so it is treated as one unit.
const PROJECT_MARKERS = new Set(['.git', '.hg', '.svn', 'node_modules', 'package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'Gemfile', 'Podfile']);

const PLACEHOLDER_BEFORE = Date.UTC(1981, 0);
const COMPOUND_EXT = /\.tar\.(gz|bz2|xz|zst)$/i;

export function extensionOf(name) {
  const compound = name.match(COMPOUND_EXT);
  return (compound ? compound[0] : path.extname(name)).toLowerCase();
}

const latest = (...dates) => Math.max(0, ...dates.filter((d) => d != null));

/**
 * @returns {{ root, scannedAt, items, errors, fileCount, totalSize }}
 */
export async function scan(root, { maxDepth = 5, cacheFile = null, onProgress = () => {}, now = Date.now() } = {}) {
  const rootStat = await lstat(root).catch((err) => {
    throw new Error(err.code === 'ENOENT' ? `Folder not found: ${root}` : `Cannot read ${root}: ${err.message}`);
  });
  if (!rootStat.isDirectory()) throw new Error(`Not a folder (or is a symlink): ${root}`);
  if (root === path.parse(root).root) throw new Error('Refusing to scan the whole disk; pick one folder.');

  const cache = await new HashCache(cacheFile).load();
  const items = [];
  const errors = [];
  let fileCount = 0;

  const fail = (p, err) => errors.push({ path: p, code: err.code ?? 'ERROR', message: err.message });

  // Each call returns the totals its parent folder needs. `opaque` = inside a
  // package or project; `listed` = within maxDepth, so eligible to be shown.
  async function visitDir(dir, depth, opaque, owner) {
    const totals = { size: 0, files: 0, other: 0, atime: 0, mtime: 0, incomplete: false, children: [] };
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (dir === root) throw Object.assign(new Error(`macOS would not let Sweep read ${root} (${err.code}). See "Permissions" in the README.`), { code: err.code });
      fail(dir, err);
      totals.incomplete = true;
      return totals;
    }
    if (owner && !opaque && entries.some((e) => PROJECT_MARKERS.has(e.name))) {
      owner.kind = 'project';
      opaque = true;
    }

    for (const entry of entries) {
      if (SKIP.has(entry.name)) continue;
      const p = path.join(dir, entry.name);
      let st;
      try {
        st = await lstat(p);
      } catch (err) {
        fail(p, err);
        totals.incomplete = true;
        continue;
      }
      if (st.isSymbolicLink() || !(st.isFile() || st.isDirectory())) {
        totals.other++; // never followed or listed, but the folder isn't empty
        continue;
      }

      const ext = extensionOf(entry.name);
      const item = {
        path: p,
        relPath: path.relative(root, p),
        name: entry.name,
        ext,
        kind: st.isFile() ? 'file' : PACKAGE_EXTS.has(ext) ? 'package' : 'folder',
        depth,
        size: st.size,
        fileCount: 1,
        createdAt: st.birthtimeMs || st.mtimeMs,
        modifiedAt: st.mtimeMs,
        listed: !opaque && depth <= maxDepth,
        incomplete: false,
        stat: { dev: st.dev, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, atimeMs: st.atimeMs, blocks: st.blocks },
      };
      item.atime = cache.trueAtime(item.stat);

      if (st.isDirectory()) {
        const sub = await visitDir(p, depth + 1, opaque || item.kind === 'package', item);
        item.size = sub.size;
        item.fileCount = sub.files;
        item.otherCount = sub.other;
        item.incomplete = sub.incomplete;
        item.children = sub.children;
        // A folder's own atime/mtime move when anyone merely lists it, so use
        // the newest file inside instead.
        item.atime = sub.atime || null;
        item.contentModifiedAt = sub.mtime || null;
      } else {
        fileCount++;
        if (fileCount % 100 === 0) onProgress({ phase: 'walk', done: fileCount });
      }

      totals.size += item.size;
      totals.files += item.fileCount;
      totals.other += item.otherCount ?? 0;
      totals.atime = latest(totals.atime, item.atime);
      totals.mtime = latest(totals.mtime, item.contentModifiedAt ?? item.modifiedAt);
      totals.incomplete ||= item.incomplete;
      if (!opaque) {
        totals.children.push(item);
        items.push(item);
      }
    }
    return totals;
  }

  const totals = await visitDir(root, 1, false, null);
  onProgress({ phase: 'walk', done: fileCount });

  const meta = await spotlightMetadata(items.map((i) => i.path), (done, total) => onProgress({ phase: 'metadata', done, total }));

  // `items` is in post-order (children before parents), so folders can roll up.
  for (const item of items) {
    const m = meta.get(item.path);
    item.addedAt = m.addedAt;
    item.isScreenCapture = m.isScreenCapture;
    // Zip files without real dates unpack as 1 Jan 1980; use the arrival date.
    if (item.createdAt < PLACEHOLDER_BEFORE && m.addedAt) item.createdAt = m.addedAt;
    if (item.kind === 'folder') {
      const newest = item.children.reduce((a, c) => ((c.lastOpenedAt ?? 0) > (a?.lastOpenedAt ?? 0) ? c : a), null);
      const viaSelf = (m.lastUsedAt ?? 0) >= (newest?.lastOpenedAt ?? 0);
      item.lastOpenedAt = (viaSelf ? m.lastUsedAt : newest.lastOpenedAt) ?? null;
      item.lastOpenedSource = viaSelf ? 'spotlight' : newest.lastOpenedSource;
      item.activeAt = latest(item.lastOpenedAt, m.addedAt, ...item.children.map((c) => c.activeAt));
    } else {
      item.lastOpenedAt = m.lastUsedAt ?? item.atime;
      item.lastOpenedSource = m.lastUsedAt != null ? 'spotlight' : 'atime';
      // A file that arrived or changed recently isn't neglected, even if its
      // last-opened date is old (dates often survive unzipping and copying).
      item.activeAt = latest(item.lastOpenedAt, m.addedAt, item.createdAt, item.contentModifiedAt ?? item.modifiedAt);
    }
    item.activeAt = Math.min(item.activeAt, now);
  }

  const listed = items.filter((i) => i.listed);
  await findDuplicates(listed, cache, fail, onProgress);
  await cache.save().catch((err) => fail(cacheFile, err));
  for (const item of items) {
    delete item.children;
    delete item.atime;
  }

  return { root, scannedAt: now, items: listed, errors, fileCount, totalSize: totals.size };
}

/** Re-measures a folder exactly as scan() did, to tell whether it has changed. */
export async function measure(dir) {
  const totals = { size: 0, files: 0, other: 0, mtime: 0 };
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const p = path.join(dir, entry.name);
    const st = await lstat(p);
    if (st.isDirectory()) {
      const sub = await measure(p);
      totals.size += sub.size;
      totals.files += sub.files;
      totals.other += sub.other;
      totals.mtime = latest(totals.mtime, sub.mtime || st.mtimeMs);
    } else if (st.isFile()) {
      totals.size += st.size;
      totals.files++;
      totals.mtime = latest(totals.mtime, st.mtimeMs);
    } else totals.other++;
  }
  return totals;
}

const COPY_NAME = /( \(\d+\)| copy( \d+)?)(?=\.[^.]*$|$)/i;

// Oldest first; ties go to the name that doesn't look like a copy, then shortest path.
export function compareOriginality(a, b) {
  return (
    a.createdAt - b.createdAt ||
    (a.addedAt ?? a.createdAt) - (b.addedAt ?? b.createdAt) ||
    COPY_NAME.test(a.name) - COPY_NAME.test(b.name) ||
    a.relPath.length - b.relPath.length ||
    (a.relPath < b.relPath ? -1 : 1)
  );
}

async function findDuplicates(items, cache, fail, onProgress) {
  const bySize = new Map();
  const seen = new Set();
  for (const item of items) {
    if (item.kind !== 'file' || item.size === 0) continue;
    // Cloud-only placeholder: reading it would trigger a download.
    if (item.stat.blocks === 0 && item.size > 4096) continue;
    // Hard links are one file under two names; removing one frees nothing.
    const inode = `${item.stat.dev}:${item.stat.ino}`;
    if (seen.has(inode)) continue;
    seen.add(inode);
    if (!bySize.has(item.size)) bySize.set(item.size, []);
    bySize.get(item.size).push(item);
  }
  const candidates = [...bySize.values()].filter((g) => g.length > 1).flat();
  const byHash = new Map();
  let done = 0;
  for (const item of candidates) {
    try {
      const hash = await cache.hash(item.path, item.stat);
      if (hash) {
        item.sha256 = hash;
        if (!byHash.has(hash)) byHash.set(hash, []);
        byHash.get(hash).push(item);
      }
    } catch (err) {
      fail(item.path, err);
    }
    onProgress({ phase: 'hash', done: ++done, total: candidates.length });
  }
  for (const group of byHash.values()) {
    if (group.length < 2) continue;
    const [original, ...copies] = group.sort(compareOriginality);
    for (const c of copies) c.duplicateOf = { path: original.path, relPath: original.relPath, name: original.name };
  }
}
