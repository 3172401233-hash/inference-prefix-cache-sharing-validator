import { PrefixCache } from './prefix-cache.js';

export function runScenario(scenario) {
  const cache = new PrefixCache();
  const results = [];

  for (const event of scenario.events) {
    switch (event.type) {
      case 'register':
        cache.registerPrefix(event.tenantId, event.modelVersion, event.digests, event.refCount ?? 0);
        results.push({ type: 'register', tenantId: event.tenantId, digests: event.digests });
        break;
      case 'request':
        results.push({ type: 'request', ...cache.processRequest(event) });
        break;
      case 'templateUpdate': {
        const invalidatedDigests = cache.invalidateFrom(
          event.tenantId,
          event.modelVersion,
          event.fromDigest,
        );
        results.push({
          type: 'templateUpdate',
          tenantId: event.tenantId,
          modelVersion: event.modelVersion,
          fromDigest: event.fromDigest,
          invalidatedDigests,
        });
        break;
      }
      case 'release':
        cache.releasePrefix(event.tenantId, event.modelVersion, event.digests);
        results.push({ type: 'release', tenantId: event.tenantId, digests: event.digests });
        break;
      default:
        throw new Error(`unknown event type: ${event.type}`);
    }
  }

  const requests = results.filter((r) => r.type === 'request');
  return {
    name: scenario.name ?? 'scenario',
    results,
    summary: {
      requests: requests.length,
      erroneousShares: requests.reduce((n, r) => n + r.erroneousShares.length, 0),
      copiedBlocks: requests.reduce((n, r) => n + r.copiedBlocks.length, 0),
      ...cache.stats(),
    },
  };
}
