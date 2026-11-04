/**
 * In-memory replacements for the localforage-backed InternalDBs,
 * so that syncer() integration tests can run fully in-memory.
 */

type Row = Record<string, any>;

export class MemForage<T = any> {
  store: Map<string, T> = new Map();

  async getItem(key: string): Promise<T | null> {
    return this.store.has(key) ? this.store.get(key)! : null;
  }

  async setItem(key: string, value: T): Promise<T> {
    this.store.set(key, value);
    return value;
  }

  async removeItem(key: string): Promise<void> {
    this.store.delete(key);
  }

  async getItems(): Promise<Record<string, T | null>> {
    const res: Record<string, T | null> = {};
    for (const [k, v] of this.store) {
      res[k] = v;
    }
    return res;
  }

  async removeItems(keys: string[]): Promise<void> {
    for (const k of keys) {
      this.store.delete(k);
    }
  }

  async keys(): Promise<string[]> {
    return [...this.store.keys()];
  }

  async clear(): Promise<void> {
    this.store.clear();
  }

  async iterate(
    iteratee: (value: T, key: string, iterationNumber: number) => any
  ): Promise<any> {
    let i = 0;
    for (const [k, v] of this.store) {
      const ret = await iteratee(v, k, i++);
      if (ret !== undefined) {
        return ret; // localforage short-circuits on defined value
      }
    }
    return undefined;
  }
}

export function newMockInternalDBs() {
  const tbl = () => new MemForage();
  return {
    versionTbl: tbl(),
    syncPlansTbl: tbl(),
    vaultRandomIDMappingTbl: tbl(),
    loggerOutputTbl: tbl(),
    simpleKVForMiscTbl: tbl(),
    prevSyncRecordsTbl: tbl(),
    profilerResultsTbl: tbl(),
    fileContentHistoryTbl: tbl(),
    // deprecated tables, kept for interface compatibility
    fileHistoryTbl: tbl(),
    syncMappingTbl: tbl(),
  };
}
