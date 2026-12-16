import path from 'node:path';

const EXTS = new Set(['.zip', '.rar', '.7z', '.tar', '.tgz', '.tar.gz', '.tar.bz2', '.tar.xz']);
const slug = (s) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const stripCopySuffix = (s) => s.replace(/( \(\d+\)| copy( \d+)?| \d+)$/i, '');

export default {
  id: 'extracted-archive',
  title: 'Archives already unzipped',
  evaluate(item, { foldersIn }) {
    if (item.kind !== 'file' || !EXTS.has(item.ext)) return null;
    const stem = item.name.slice(0, -item.ext.length);
    if (!slug(stem)) return null;
    const folders = foldersIn(path.dirname(item.path)).filter((f) => f.fileCount > 0);
    const result = (verdict, folder, reason) => ({ verdict, reason, ruleId: this.id, dependsOn: folder.path });

    const exact = folders.find((f) => f.name === stem) ?? folders.find((f) => slug(f.name) === slug(stem));
    if (exact) {
      // Unpacked contents are rarely smaller than the archive they came from.
      if (exact.size < item.size * 0.9) {
        return result('review', exact, `May be unzipped into ${exact.name}, but that folder is smaller than the archive`);
      }
      return result('safe', exact, `Already unzipped into ${exact.name}`);
    }
    const loose = folders.find((f) => slug(stripCopySuffix(f.name)) === slug(stripCopySuffix(stem)));
    return loose ? result('review', loose, `May already be unzipped into ${loose.name} (names differ slightly)`) : null;
  },
};
