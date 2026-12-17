// Re-checks approved items, moves the ones that pass to the Trash, and logs them.
import { lstat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { appendLog, readLog } from './removal-log.js';
import { measure } from './scanner.js';
import { finderTrash } from './trash.js';

const isGone = (item) => lstat(item.path).then(() => false, (err) => err.code === 'ENOENT');

async function unchanged(item) {
  const st = await lstat(item.path);
  if (st.isSymbolicLink() || st.ino !== item.stat.ino) return false;
  if (item.kind === 'file' || st.isFile()) {
    return st.isFile() && st.size === item.size && st.mtimeMs === item.modifiedAt;
  }
  const now = await measure(item.path);
  return now.size === item.size && now.files === item.fileCount && now.other === (item.otherCount ?? 0) && (now.mtime || null) === item.contentModifiedAt;
}

/** Returns why an item must not be moved, or null if it is fine to move. */
async function objection(item, { root, rootReal, trashDevice, lookup, leaving }) {
  try {
    // realpath follows every symlink, so a swapped parent folder shows up here.
    if ((await realpath(root)) !== rootReal) return 'The scanned folder was moved or replaced';
    const real = await realpath(item.path);
    if (!real.startsWith(rootReal + path.sep) || real !== path.join(rootReal, item.relPath)) {
      return 'It is no longer inside the scanned folder';
    }
    // Finder can delete outright on drives that have no Trash.
    if ((await lstat(item.path)).dev !== trashDevice) return 'It is on another drive, where moving to the Trash may not be reversible';
    if (item.incomplete) return 'Part of it could not be read, so it can’t be checked';
    if (!(await unchanged(item))) return 'It changed since the scan';
  } catch (err) {
    return err.code === 'ENOENT' ? 'It is no longer there' : `It could not be checked (${err.code ?? err.message})`;
  }

  // "Identical copy of X" is only a good reason while X is still there.
  for (const { dependsOn } of item.matches) {
    if (!dependsOn || leaving(dependsOn)) continue; // chosen knowingly; the page warned about it
    const other = lookup(dependsOn);
    try {
      if (other.kind === 'file' ? await unchanged(other) : (await measure(other.path)).size >= other.size) continue;
    } catch {
      // missing or unreadable: treat as gone
    }
    return `${other?.name ?? 'The item it depends on'} is gone or changed, so this may be the only copy`;
  }
  return null;
}

/**
 * @param items findings to remove, with no item inside another
 * @param opts.lookup path -> scanned item
 */
export async function removeItems(items, {
  root, rootReal, lookup, dryRun = false, trash = finderTrash, logFile, trashDevice,
  onProgress = () => {}, shouldStop = () => false,
}) {
  trashDevice ??= (await lstat(homedir())).dev;
  if (!dryRun) await readLog(logFile); // don't start if removals couldn't be recorded
  const chosen = new Set(items.map((i) => i.path));
  const leaving = (p) => {
    for (let d = p; d.length > root.length; d = path.dirname(d)) if (chosen.has(d)) return true;
    return false;
  };
  const checks = { root, rootReal, trashDevice, lookup, leaving };
  const total = items.length;
  const moved = [];
  const skipped = [];
  const ready = [];
  let fatal = null;

  // Checking is the first half of the progress, moving the second.
  for (const [n, item] of items.entries()) {
    if (shouldStop()) break;
    const why = await objection(item, checks);
    if (why) skipped.push({ relPath: item.relPath, why });
    else ready.push(item);
    onProgress({ done: dryRun ? n + 1 : (n + 1) / 2, total });
  }

  if (dryRun) {
    moved.push(...ready);
  } else if (ready.length && !shouldStop()) {
    // All in one go, so Finder plays its sound once. It works through them in order.
    let next = 0;
    const watch = setInterval(async () => {
      const from = next;
      let at = from;
      while (at < ready.length && (await isGone(ready[at]))) at++;
      if (at > next) onProgress({ done: (total + (next = at)) / 2, total });
    }, 250);
    const results = await trash(ready.map((item) => item.path)).finally(() => clearInterval(watch));

    const entries = [];
    for (const [n, item] of ready.entries()) {
      // Trust the disk, not the reply: moved means the original path is gone.
      if (await isGone(item)) {
        moved.push(item);
        entries.push({
          timestamp: new Date().toISOString(),
          originalPath: item.path,
          size: item.size,
          reason: item.matches.map((m) => m.reason).join('; '),
          kind: item.kind,
          trashedTo: results[n].trashedTo,
        });
        continue;
      }
      skipped.push({ relPath: item.relPath, why: results[n].error ? `Finder could not move it: ${results[n].error}` : 'Finder did not move it' });
      if (results[n].code === '-1743') {
        fatal = 'macOS is blocking Sweep from controlling Finder. Allow it in System Settings > Privacy & Security > Automation, then try again.';
      }
    }
    if (entries.length) {
      await appendLog(entries, logFile).catch((err) => {
        fatal = `The items were moved, but the removal log could not be written: ${err.message}`;
      });
    }
  }
  return {
    dryRun, error: fatal, skipped, moved: moved.length,
    movedSize: moved.reduce((sum, item) => sum + item.size, 0),
    notAttempted: items.length - moved.length - skipped.length,
  };
}
