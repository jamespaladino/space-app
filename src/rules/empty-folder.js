export default {
  id: 'empty-folder',
  title: 'Empty folders',
  evaluate(item) {
    // otherCount: links and the like, which Sweep doesn't list but which aren't nothing.
    if (item.kind !== 'folder' || item.fileCount > 0 || item.otherCount > 0 || item.incomplete) return null;
    // Never Safe: an empty folder may be one you set up to fill later.
    return { verdict: 'review', reason: 'No files inside', ruleId: this.id };
  },
};
