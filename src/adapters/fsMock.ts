import type { Entity } from "../infra/baseTypes";
import { FakeFs } from "./fsAll";

type FailureSpec = {
  afterTimes: number;
  error?: Error;
};

/**
 * An in-memory FakeFs implementation for tests.
 *
 * It stores everything in plain Maps, records every operation (with args)
 * into a call log, and supports fault injection so that callers can
 * simulate flaky or broken remotes.
 */
export class FakeFsMock extends FakeFs {
  kind: "mock";

  /** folder keys end with "/" */
  files: Map<string, Entity>;
  folders: Map<string, Entity>;
  /** raw content by file key */
  contents: Map<string, ArrayBuffer>;
  /** every successful operation, in order */
  callLog: { op: string; key?: string; key2?: string }[];
  /** fault injection: op name -> how many calls should succeed before failing */
  failures: Map<string, FailureSpec>;
  private opCounters: Map<string, number>;

  constructor() {
    super();
    this.kind = "mock";
    this.files = new Map();
    this.folders = new Map();
    this.contents = new Map();
    this.callLog = [];
    this.failures = new Map();
    this.opCounters = new Map();
  }

  /**
   * Seed files (folders end with "/"). Content defaults to the utf8 bytes
   * of `defaultContent` when not explicitly given.
   */
  seed(entities: Entity[], defaultContent = "") {
    const now = Date.now();
    for (const e of entities) {
      const key = e.key!;
      if (key.endsWith("/")) {
        this.folders.set(key, {
          mtimeCli: now,
          mtimeSvr: now,
          ...e,
          key,
          keyRaw: e.keyRaw ?? key,
        });
      } else {
        const content =
          this.contents.get(key) ??
          (new TextEncoder().encode(defaultContent).buffer as ArrayBuffer);
        this.files.set(key, {
          mtimeCli: now,
          mtimeSvr: now,
          ...e,
          key,
          keyRaw: e.keyRaw ?? key,
        });
        this.contents.set(key, content);
      }
    }
  }

  /** Make the `afterTimes + 1`-th call of `op` throw. */
  injectFailure(op: string, afterTimes: number, error?: Error) {
    this.failures.set(op, { afterTimes, error });
  }

  /** Convenience accessor for assertions. */
  fileKeys(): string[] {
    return [...this.files.keys()].sort();
  }

  folderKeys(): string[] {
    return [...this.folders.keys()].sort();
  }

  countOps(op: string): number {
    return this.callLog.filter((x) => x.op === op).length;
  }

  private record(op: string, key?: string, key2?: string) {
    this.callLog.push({ op, key, key2 });
    const n = (this.opCounters.get(op) ?? 0) + 1;
    this.opCounters.set(op, n);
    const f = this.failures.get(op);
    if (f && n > f.afterTimes) {
      throw f.error ?? new Error(`injected failure for ${op} #${n}`);
    }
  }

  private mustNotExist(key: string) {
    if (this.files.has(key) || this.folders.has(key)) {
      throw new Error(`mock fs: ${key} already exists`);
    }
  }

  async walk(): Promise<Entity[]> {
    this.record("walk");
    const res: Entity[] = [
      ...[...this.folders.values()],
      ...[...this.files.values()],
    ];
    return res;
  }

  async walkPartial(): Promise<Entity[]> {
    return await this.walk();
  }

  async stat(key: string): Promise<Entity> {
    const e = this.files.get(key) ?? this.folders.get(key);
    if (e === undefined) {
      throw new Error(`mock fs: no such file or folder ${key}`);
    }
    return e;
  }

  async mkdir(key: string, mtime?: number, ctime?: number): Promise<Entity> {
    this.record("mkdir", key);
    const now = Date.now();
    const e: Entity = {
      key,
      keyRaw: key,
      mtimeCli: ctime ?? now,
      mtimeSvr: mtime ?? now,
      sizeRaw: 0,
      size: 0,
    };
    if (!key.endsWith("/")) {
      throw new Error(`mock fs: folder key should end with /: ${key}`);
    }
    this.mustNotExist(key);
    this.folders.set(key, e);
    return e;
  }

  async writeFile(
    key: string,
    content: ArrayBuffer,
    mtime: number,
    ctime: number
  ): Promise<Entity> {
    this.record("writeFile", key);
    const e: Entity = {
      key,
      keyRaw: key,
      mtimeCli: ctime,
      mtimeSvr: mtime,
      sizeRaw: content.byteLength,
      size: content.byteLength,
    };
    this.files.set(key, e);
    this.contents.set(key, content);
    return e;
  }

  async readFile(key: string): Promise<ArrayBuffer> {
    this.record("readFile", key);
    const c = this.contents.get(key);
    if (c === undefined) {
      throw new Error(`mock fs: no such file ${key}`);
    }
    return c;
  }

  async rename(key1: string, key2: string): Promise<void> {
    this.record("rename", key1, key2);
    const e = this.files.get(key1) ?? this.folders.get(key1);
    if (e === undefined) {
      throw new Error(`mock fs: no such file or folder ${key1}`);
    }
    if (this.files.has(key1)) {
      this.files.delete(key1);
      this.contents.set(key2, this.contents.get(key1)!);
      this.contents.delete(key1);
      this.files.set(key2, { ...e, key: key2, keyRaw: key2 });
    } else {
      this.folders.delete(key1);
      this.folders.set(key2, { ...e, key: key2, keyRaw: key2 });
    }
  }

  async rm(key: string): Promise<void> {
    this.record("rm", key);
    if (key.endsWith("/")) {
      // recursive delete of subtree
      for (const k of [...this.files.keys()]) {
        if (k.startsWith(key)) {
          this.files.delete(k);
          this.contents.delete(k);
        }
      }
      for (const k of [...this.folders.keys()]) {
        if (k === key || k.startsWith(key)) {
          this.folders.delete(k);
        }
      }
    } else {
      this.files.delete(key);
      this.contents.delete(key);
    }
  }

  async checkConnect(callbackFunc?: any): Promise<boolean> {
    return await this.checkConnectCommonOps(callbackFunc);
  }

  async getUserDisplayName(): Promise<string> {
    return "mock-user";
  }

  async revokeAuth(): Promise<any> {
    return undefined;
  }

  allowEmptyFile(): boolean {
    return true;
  }
}
