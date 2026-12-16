import { installedApps } from './apps.js';
import { classify } from './classify.js';
import { CACHE_FILE } from './hash.js';
import { scan } from './scanner.js';

export async function analyze(config, onProgress, { cacheFile = CACHE_FILE, appDirs } = {}) {
  const [result, apps] = await Promise.all([
    scan(config.folder, { maxDepth: config.maxDepth, cacheFile, onProgress }),
    installedApps(appDirs),
  ]);
  return { scan: result, ...classify(result, { config, apps }) };
}
