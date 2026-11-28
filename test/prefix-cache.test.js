import test from 'node:test';
import assert from 'node:assert/strict';
import { PrefixCache, ShareViolation } from '../src/prefix-cache.js';
import { runScenario } from '../src/simulator.js';

test('longest common prefix: partial match falls back from first divergence', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['d0', 'd1', 'd2']);
  const report = cache.processRequest({
    id: 'r1',
    tenantId: 'tenant-a',
    modelVersion: 'v1',
    digests: ['d0', 'd1', 'x2', 'x3'],
  });
  assert.equal(report.matchedBlocks, 2);
  assert.deepEqual(report.matchedDigests, ['d0', 'd1']);
  assert.deepEqual(report.erroneousShares, []);
  assert.equal(report.fallbackFrom, 2);
  assert.deepEqual(report.fallbackRange, [2, 4]);
});

test('tenant conflict: shared system prefix is not reused across tenants', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['sys0', 'sys1']);

  const first = cache.processRequest({
    id: 'b1',
    tenantId: 'tenant-b',
    modelVersion: 'v1',
    digests: ['sys0', 'sys1', 'b2'],
  });
  assert.equal(first.matchedBlocks, 0);
  assert.equal(first.erroneousShares.length, 1);
  assert.equal(first.erroneousShares[0].reason, ShareViolation.TENANT_CONFLICT);
  assert.equal(first.erroneousShares[0].blockTenantId, 'tenant-a');
  assert.deepEqual(first.copiedBlocks, ['sys0', 'sys1']);
  assert.deepEqual(first.fallbackRange, [0, 3]);

  const ownerBlock = cache.blocks.get('sys0');
  assert.equal(ownerBlock.tenantId, 'tenant-a');
  assert.equal(ownerBlock.refCount, 0);

  const second = cache.processRequest({
    id: 'b2',
    tenantId: 'tenant-b',
    modelVersion: 'v1',
    digests: ['sys0', 'sys1', 'b2'],
  });
  assert.equal(second.matchedBlocks, 3);
  assert.deepEqual(second.erroneousShares, []);
  assert.deepEqual(second.copiedBlocks, []);
});

test('model switch: same tenant and prefix but different model version cannot reuse', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['p0', 'p1']);

  const report = cache.processRequest({
    id: 'r1',
    tenantId: 'tenant-a',
    modelVersion: 'v2',
    digests: ['p0', 'p1'],
  });
  assert.equal(report.matchedBlocks, 0);
  assert.equal(report.erroneousShares[0].reason, ShareViolation.MODEL_MISMATCH);
  assert.equal(report.erroneousShares[0].blockModelVersion, 'v1');
  assert.deepEqual(report.copiedBlocks, ['p0', 'p1']);

  const v1Block = cache.blocks.get('p0');
  assert.equal(v1Block.modelVersion, 'v1');
  assert.equal(v1Block.refCount, 0);
});

test('template update invalidates the affected chain and stale references are flagged', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['t0', 't1', 't2']);

  const invalidated = cache.invalidateFrom('tenant-a', 'v1', 't1');
  assert.deepEqual(invalidated.sort(), ['t1', 't2']);
  assert.equal(cache.blocks.get('t0').valid, true);
  assert.equal(cache.blocks.get('t1').valid, false);
  assert.equal(cache.blocks.get('t2').valid, false);

  const stale = cache.processRequest({
    id: 'r1',
    tenantId: 'tenant-a',
    modelVersion: 'v1',
    digests: ['t0', 't1', 't2'],
  });
  assert.equal(stale.matchedBlocks, 1);
  assert.equal(stale.erroneousShares[0].reason, ShareViolation.STALE_PREFIX);
  assert.equal(stale.fallbackFrom, 1);

  const fresh = cache.processRequest({
    id: 'r2',
    tenantId: 'tenant-a',
    modelVersion: 'v1',
    digests: ['t0', 'n1', 'n2'],
  });
  assert.equal(fresh.matchedBlocks, 1);
  assert.deepEqual(fresh.fallbackRange, [1, 3]);
});

test('template update of one tenant does not invalidate another tenant blocks', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['s0', 'a1']);
  cache.registerPrefix('tenant-b', 'v1', ['s0', 'b1']);

  cache.invalidateFrom('tenant-a', 'v1', 's0');
  const report = cache.processRequest({
    id: 'r1',
    tenantId: 'tenant-b',
    modelVersion: 'v1',
    digests: ['s0', 'b1'],
  });
  assert.equal(report.matchedBlocks, 2);
  assert.deepEqual(report.erroneousShares, []);
});

test('reference counts track matched requests and releases', () => {
  const cache = new PrefixCache();
  cache.registerPrefix('tenant-a', 'v1', ['d0', 'd1']);
  cache.processRequest({ tenantId: 'tenant-a', modelVersion: 'v1', digests: ['d0', 'd1'] });
  cache.processRequest({ tenantId: 'tenant-a', modelVersion: 'v1', digests: ['d0'] });
  assert.equal(cache.blocks.get('d0').refCount, 2);
  assert.equal(cache.blocks.get('d1').refCount, 1);
  cache.releasePrefix('tenant-a', 'v1', ['d0', 'd1']);
  assert.equal(cache.blocks.get('d0').refCount, 1);
  assert.equal(cache.blocks.get('d1').refCount, 0);
});

test('scenario: template change while old shared prefix is still referenced', () => {
  const report = runScenario({
    name: 'mixed-context-prevention',
    events: [
      { type: 'register', tenantId: 'tenant-a', modelVersion: 'v1', digests: ['sys0', 'sys1', 'a2'] },
      { type: 'request', id: 'b1', tenantId: 'tenant-b', modelVersion: 'v1', digests: ['sys0', 'sys1', 'b2'] },
      { type: 'templateUpdate', tenantId: 'tenant-a', modelVersion: 'v1', fromDigest: 'a2' },
      { type: 'request', id: 'a1', tenantId: 'tenant-a', modelVersion: 'v1', digests: ['sys0', 'sys1', 'a2'] },
      { type: 'request', id: 'a2', tenantId: 'tenant-a', modelVersion: 'v1', digests: ['sys0', 'sys1', 'a3'] },
    ],
  });

  const [b1, a1, a2] = report.results.filter((r) => r.type === 'request');
  assert.equal(b1.erroneousShares[0].reason, ShareViolation.TENANT_CONFLICT);
  assert.deepEqual(b1.copiedBlocks, ['sys0', 'sys1']);

  assert.equal(a1.matchedBlocks, 2);
  assert.equal(a1.erroneousShares[0].reason, ShareViolation.STALE_PREFIX);
  assert.equal(a1.fallbackFrom, 2);

  assert.equal(a2.matchedBlocks, 2);
  assert.deepEqual(a2.erroneousShares, []);
  assert.deepEqual(a2.fallbackRange, [2, 3]);

  const update = report.results.find((r) => r.type === 'templateUpdate');
  assert.deepEqual(update.invalidatedDigests, ['a2']);
  assert.equal(report.summary.erroneousShares, 2);
});
