// Pure selection logic, shared by the page and the tests. Paths are relative
// to the scanned folder.

function* parents(relPath) {
  for (let i = relPath.lastIndexOf('/'); i > 0; i = relPath.lastIndexOf('/', i - 1)) yield relPath.slice(0, i);
}

const plain = (s) => s.normalize('NFC').toLowerCase();

/** Items whose name, folder or reason contains every word of the search. */
export function searchItems(items, query) {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter((i) => {
    const text = plain([i.relPath, ...i.reasons].join('\n'));
    return words.every((w) => text.includes(w));
  });
}

/** Works out what a set of ticked ids really means. */
export function resolveSelection(items, selected) {
  const byPath = new Map(items.map((i) => [i.relPath, i]));
  const ticked = new Set(items.filter((i) => selected.has(i.id)).map((i) => i.relPath));
  const folderOf = (p) => {
    for (const d of parents(p)) if (ticked.has(d)) return d;
    return null;
  };
  // Items already going because their folder is ticked: id -> folder path.
  const covered = new Map();
  for (const i of items) {
    const folder = folderOf(i.relPath);
    if (folder) covered.set(i.id, folder);
  }
  const moving = items.filter((i) => selected.has(i.id) && !covered.has(i.id));

  // Does the content at this path still exist somewhere afterwards? A removed
  // item can survive through the copy or folder it depends on.
  // A folder only survives whole: losing a file inside it counts as a loss.
  const survives = (p, seen = []) => {
    if (seen.includes(p)) return false;
    const path = [...seen, p];
    if (ticked.has(p) || folderOf(p)) return (byPath.get(p)?.dependsOn ?? []).some((d) => survives(d, path));
    if (byPath.has(p) && byPath.get(p).kind !== 'folder') return true;
    return [...ticked].every((t) => !t.startsWith(`${p}/`) || survives(t, path));
  };
  const lastCopies = items.filter(
    (i) => (selected.has(i.id) || covered.has(i.id)) && i.dependsOn.length && !i.dependsOn.some((d) => survives(d)),
  );
  return { moving, covered, lastCopies, size: moving.reduce((s, i) => s + i.size, 0) };
}

/**
 * The items a removal really moved. Items are handled in order, so when it stops
 * early the ones it never reached are at the end.
 */
export function movedItems(moving, { skipped, notAttempted }) {
  const left = new Set(skipped.map((s) => s.relPath));
  return moving.slice(0, moving.length - notAttempted).filter((i) => !left.has(i.relPath));
}
