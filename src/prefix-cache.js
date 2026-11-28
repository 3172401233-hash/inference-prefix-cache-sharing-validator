export const ShareViolation = Object.freeze({
  TENANT_CONFLICT: 'tenant-conflict',
  MODEL_MISMATCH: 'model-mismatch',
  STALE_PREFIX: 'stale-prefix',
});

export class PrefixCache {
  constructor() {
    this.blocks = new Map();
    this.privateCopies = new Map();
    this.children = new Map();
  }

  #copyKey(tenantId, modelVersion, digest) {
    return `${tenantId}|${modelVersion}|${digest}`;
  }

  #findOwned(tenantId, modelVersion, digest) {
    const copy = this.privateCopies.get(this.#copyKey(tenantId, modelVersion, digest));
    if (copy) return copy;
    const shared = this.blocks.get(digest);
    if (shared && shared.tenantId === tenantId && shared.modelVersion === modelVersion) {
      return shared;
    }
    return null;
  }

  #storeOwned(tenantId, modelVersion, digest, refCount) {
    const existing = this.#findOwned(tenantId, modelVersion, digest);
    if (existing) {
      if (!existing.valid) {
        existing.valid = true;
        existing.refCount = refCount;
      }
      return { block: existing, copied: false };
    }
    const foreign = this.blocks.get(digest);
    const copied = Boolean(foreign);
    const block = { digest, tenantId, modelVersion, refCount, valid: true, copied };
    if (copied) {
      this.privateCopies.set(this.#copyKey(tenantId, modelVersion, digest), block);
    } else {
      this.blocks.set(digest, block);
    }
    return { block, copied };
  }

  #link(parentDigest, childDigest) {
    if (!parentDigest) return;
    if (!this.children.has(parentDigest)) this.children.set(parentDigest, new Set());
    this.children.get(parentDigest).add(childDigest);
  }

  registerPrefix(tenantId, modelVersion, digests, refCount = 0) {
    let parent = null;
    for (const digest of digests) {
      this.#storeOwned(tenantId, modelVersion, digest, refCount);
      this.#link(parent, digest);
      parent = digest;
    }
  }

  releasePrefix(tenantId, modelVersion, digests) {
    for (const digest of digests) {
      const block = this.#findOwned(tenantId, modelVersion, digest);
      if (block && block.refCount > 0) block.refCount -= 1;
    }
  }

  invalidateFrom(tenantId, modelVersion, fromDigest) {
    const invalidated = [];
    const seen = new Set();
    const queue = [fromDigest];
    while (queue.length > 0) {
      const digest = queue.shift();
      if (seen.has(digest)) continue;
      seen.add(digest);
      const owned = this.#findOwned(tenantId, modelVersion, digest);
      if (owned && owned.valid) {
        owned.valid = false;
        owned.refCount = 0;
        invalidated.push(digest);
      }
      for (const child of this.children.get(digest) ?? []) queue.push(child);
    }
    return invalidated;
  }

  processRequest(request) {
    const { id = null, tenantId, modelVersion, digests } = request;
    const matchedDigests = [];
    const erroneousShares = [];
    const copiedBlocks = [];
    let stop = digests.length;

    for (let i = 0; i < digests.length; i += 1) {
      const digest = digests[i];
      const owned = this.#findOwned(tenantId, modelVersion, digest);
      if (owned && owned.valid) {
        matchedDigests.push(digest);
        continue;
      }
      if (owned && !owned.valid) {
        erroneousShares.push({
          digest,
          reason: ShareViolation.STALE_PREFIX,
          blockTenantId: tenantId,
          blockModelVersion: modelVersion,
        });
      } else {
        const foreign = this.blocks.get(digest);
        if (foreign && foreign.valid) {
          const reason = foreign.tenantId !== tenantId
            ? ShareViolation.TENANT_CONFLICT
            : ShareViolation.MODEL_MISMATCH;
          erroneousShares.push({
            digest,
            reason,
            blockTenantId: foreign.tenantId,
            blockModelVersion: foreign.modelVersion,
          });
          copiedBlocks.push(digest);
        }
      }
      stop = i;
      break;
    }

    for (const digest of matchedDigests) {
      this.#findOwned(tenantId, modelVersion, digest).refCount += 1;
    }

    let parent = matchedDigests.length > 0 ? matchedDigests[matchedDigests.length - 1] : null;
    for (let i = stop; i < digests.length; i += 1) {
      const { block, copied } = this.#storeOwned(tenantId, modelVersion, digests[i], 0);
      block.refCount += 1;
      if (copied && !copiedBlocks.includes(digests[i])) copiedBlocks.push(digests[i]);
      this.#link(parent, digests[i]);
      parent = digests[i];
    }

    return {
      requestId: id,
      tenantId,
      modelVersion,
      matchedBlocks: matchedDigests.length,
      matchedDigests,
      erroneousShares,
      copiedBlocks,
      fallbackFrom: stop,
      fallbackRange: [stop, digests.length],
    };
  }

  stats() {
    let sharedBlocks = 0;
    let sharedValid = 0;
    for (const block of this.blocks.values()) {
      sharedBlocks += 1;
      if (block.valid) sharedValid += 1;
    }
    return {
      sharedBlocks,
      sharedValid,
      privateCopies: this.privateCopies.size,
    };
  }
}
