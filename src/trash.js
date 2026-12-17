// Moves items to the macOS Trash through Finder, so "Put Back" works.
// This is the only file that changes anything in your folders.
import { execFile } from 'node:child_process';
import { lstat } from 'node:fs/promises';

const US = '\x1f';
const MAX_ARGS = 500_000; // bytes of paths per request; macOS allows about 1 MB
// No point asking again: cancelled by you, still busy, or not allowed to control Finder.
const FINAL = ['-128', '-1712', '-1743'];

// Finder plays its sound once per request, so everything goes in a single one.
// Paths arrive as arguments, never as script text, so no name can break out of
// the script. The reply lists where each item ended up, in the same order.
const SCRIPT = `on run argv
  set US to character id 31
  set fs to {}
  repeat with p in argv
    set end of fs to (POSIX file (contents of p)) as alias
  end repeat
  with timeout of 3600 seconds
    tell application "Finder" to set r to delete fs
  end timeout
  if class of r is not list then set r to {r}
  set out to ""
  repeat with x in r
    set t to ""
    try
      tell application "Finder" to set t to POSIX path of ((contents of x) as alias)
    end try
    set out to out & t & US
  end repeat
  return out
end run`;

const askFinder = (paths) => new Promise((resolve) => {
  execFile('/usr/bin/osascript', ['-e', SCRIPT, ...paths], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (!err) return resolve({ trashedTo: stdout.split(US).slice(0, -1) });
    const [, error, code] = stderr.trim().match(/execution error: ([\s\S]*) \((-?\d+)\)$/) ?? [];
    resolve({ code: code ?? 'osascript', error: error ?? (stderr.trim() || err.message) });
  });
});

const isThere = (p) => lstat(p).then(() => true, (err) => err.code !== 'ENOENT');

async function move(paths, ask) {
  const { trashedTo, code, error } = await ask(paths);
  if (!error) return paths.map((_, i) => ({ trashedTo: (trashedTo.length === paths.length && trashedTo[i]) || undefined }));
  if (paths.length === 1 || FINAL.includes(code)) return paths.map(() => ({ code, error }));
  // One bad item fails the whole request, so halve what is left until it stands alone.
  const results = paths.map(() => ({}));
  const left = [];
  for (const [i, p] of paths.entries()) if (await isThere(p)) left.push(i);
  const middle = Math.ceil(left.length / 2);
  for (const half of [left.slice(0, middle), left.slice(middle)]) {
    if (!half.length) continue;
    const tried = await move(half.map((i) => paths[i]), ask);
    half.forEach((i, n) => (results[i] = tried[n]));
    if (tried.some((r) => FINAL.includes(r.code))) {
      for (const i of left) if (!results[i].error && !half.includes(i) && (await isThere(paths[i]))) results[i] = tried.find((r) => FINAL.includes(r.code));
      break;
    }
  }
  return results;
}

/** @returns {Promise<Array<{ trashedTo?: string, code?: string, error?: string }>>} one entry per path */
export async function finderTrash(paths, { ask = askFinder } = {}) {
  const results = [];
  for (let i = 0; i < paths.length; ) {
    let end = i;
    for (let bytes = 0; end < paths.length && (end === i || bytes + Buffer.byteLength(paths[end]) < MAX_ARGS); end++) bytes += Buffer.byteLength(paths[end]) + 1;
    results.push(...(await move(paths.slice(i, end), ask)));
    i = end;
  }
  return results;
}
