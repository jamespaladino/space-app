import { matchInstalledApp } from '../apps.js';

const EXTS = new Set(['.dmg', '.pkg', '.mpkg']);

export default {
  id: 'installer',
  title: 'Installers',
  evaluate(item, { apps }) {
    if (!EXTS.has(item.ext) || item.kind === 'folder') return null;
    const match = matchInstalledApp(item.name.slice(0, -item.ext.length), apps);
    if (match?.strength === 'strong') {
      return { verdict: 'safe', reason: `Installer for ${match.app}, which is already installed`, ruleId: this.id };
    }
    if (match) return { verdict: 'review', reason: `Might be the installer for ${match.app}, which is installed`, ruleId: this.id };
    return { verdict: 'review', reason: 'Installer with no matching app installed', ruleId: this.id };
  },
};
