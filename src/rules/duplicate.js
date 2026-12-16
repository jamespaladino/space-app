import path from 'node:path';

export default {
  id: 'duplicate',
  title: 'Duplicates',
  evaluate(item) {
    const original = item.duplicateOf;
    if (!original) return null;
    const dir = path.dirname(original.relPath);
    const sameFolder = dir === path.dirname(item.relPath);
    const where = sameFolder ? '' : dir === '.' ? ' in the main folder' : ` in ${dir}`;
    // A copy in another folder may belong to a set (a font kit, a web page), so ask.
    // dependsOn: this verdict only holds while that other item is kept.
    return { verdict: sameFolder ? 'safe' : 'review', reason: `Identical copy of ${original.name}${where}`, ruleId: this.id, dependsOn: original.path };
  },
};
