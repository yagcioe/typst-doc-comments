'use strict';

/**
 * LRU cache of promises. Failures are not kept, so they are retried.
 * @template T
 */
class PromiseCache {
  /** @param {number} capacity */
  constructor(capacity) {
    this.capacity = capacity;
    /** @type {Map<string, Promise<T>>} */
    this.entries = new Map();
  }

  /**
   * @param {string} key
   * @param {() => Promise<T>} create
   * @returns {Promise<T>}
   */
  get(key, create) {
    let entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
    } else {
      entry = create();
      const created = entry;
      created.catch(() => {
        if (this.entries.get(key) === created) this.entries.delete(key);
      });
    }
    this.entries.set(key, entry);
    if (this.entries.size > this.capacity) {
      this.entries.delete(/** @type {string} */ (this.entries.keys().next().value));
    }
    return entry;
  }
}

module.exports = { PromiseCache };
