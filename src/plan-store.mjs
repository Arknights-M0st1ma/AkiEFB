import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { fetchSimBrief } from './simbrief.mjs';
import { restorePlanUnits } from '../public/plan-units.js';
import { enrichNavlog } from './navlog-metadata.mjs';
import { needsPlanMetadata, repairSamePlanMetadata } from './plan-metadata-repair.mjs';

export function createPlanStore({ directory, loader = fetchSimBrief, metadataLoader=loader, now = Date.now } = {}) {
  const cache = new Map(), pending = new Map(), metadataChecked=new Set();
  return async function getPlan(pilotId, force = false) {
    if (!/^\d{1,12}$/u.test(pilotId)) throw new Error('Invalid Pilot ID');
    // Concurrent refreshes share the same upstream request.
    if (pending.has(pilotId)) return pending.get(pilotId);
    const operation = (async () => {
      let item = cache.get(pilotId);
      const path = new URL(`plan-${pilotId}.json`, directory);
      if (!item) {
        try {
          const disk = JSON.parse(await readFile(path, 'utf8'));
          if ([3,4,5].includes(disk.version) && disk.plan?.flight && disk.plan?.planned) item = {...disk,plan:restorePlanUnits(disk.plan)};
        } catch { /* No usable disk copy yet. */ }
      }
      // A successful plan remains pinned across page reloads and server restarts.
      if (item && !force) {
        if(!metadataChecked.has(pilotId) && needsPlanMetadata(item.plan)) {
          metadataChecked.add(pilotId);
          try {
            const candidate=await metadataLoader({pilotId});
            if(repairSamePlanMetadata(item.plan,candidate)) {
              item.version=5;
              const temp=new URL(`plan-${pilotId}.metadata.tmp`,directory);
              await writeFile(temp,JSON.stringify(item));await rename(temp,path);
            }
          } catch { /* Missing metadata must never replace or discard the pinned flight. */ }
        }
        cache.set(pilotId, item);
        return { ...item, plan:enrichNavlog(item.plan), stale: false };
      }
      try {
        const plan = enrichNavlog(await loader({ pilotId }));
        item = { version: 5, at: now(), plan };
        cache.set(pilotId, item);
        if (cache.size > 30) cache.delete(cache.keys().next().value);
        try {
          await mkdir(directory, { recursive: true });
          const temp = new URL(`plan-${pilotId}.tmp`, directory);
          await writeFile(temp, JSON.stringify(item));
          await rename(temp, path);
        } catch { /* In-memory successful data remains usable when disk is unavailable. */ }
        return { ...item, stale: false };
      } catch (error) {
        const reason = error.cause?.code || error.code || error.name;
        const message = error instanceof TypeError || error.name === 'TimeoutError'
          ? `Could not connect to SimBrief (${reason}). Try again.` : error.message;
        if (item) { cache.set(pilotId, item); return { ...item, stale: true, error: message }; }
        throw new Error(message, { cause: error });
      }
    })();
    pending.set(pilotId, operation);
    try { return await operation; } finally { pending.delete(pilotId); }
  };
}
