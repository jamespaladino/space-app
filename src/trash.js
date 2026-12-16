// Moves items to the macOS Trash through Finder, so "Put Back" works.
// This is the only file that changes anything in your folders.
import { execFile } from 'node:child_process';

const US = '\x1f';
const RS = '\x1e';

// Paths arrive as arguments, never as script text, so no name can break out of
// the script. Each item is tried on its own: one failure doesn't stop the rest.
const SCRIPT = `on run argv
  set US to character id 31
  set RS to character id 30
  set out to ""
  repeat with p in argv
    try
      set f to (POSIX file (contents of p)) as alias
      with timeout of 120 seconds
        tell application "Finder" to set r to delete f
      end timeout
      set t to ""
      try
        tell application "Finder" to set t to POSIX path of (r as alias)
      end try
      set out to out & "ok" & US & t & RS
    on error m number n
      set out to out & n & US & m & RS
    end try
  end repeat
  return out
end run`;

/** @returns {Promise<Array<{ trashedTo?: string, code?: string, error?: string }>>} one entry per path */
export function finderTrash(paths) {
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', ['-e', SCRIPT, ...paths], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      const rows = stdout.split(RS).map((r) => r.split(US));
      resolve(
        paths.map((_, i) => {
          const [status, detail] = rows[i] ?? [];
          if (status === 'ok') return { trashedTo: detail || undefined };
          if (detail !== undefined) return { code: status, error: detail };
          return { code: 'osascript', error: stderr.trim() || err?.message || 'Finder gave no answer' };
        }),
      );
    });
  });
}
