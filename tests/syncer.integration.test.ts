import { strict as assert } from "assert";
import { webcrypto } from "crypto";

import type { RemotelySavePluginSettings } from "../src/infra/baseTypes";
import { FakeFsMock } from "../src/adapters/fsMock";
import { newMockInternalDBs } from "./memdb";

// sync.ts -> localdb.ts -> localforage, and fsEncrypt.ts -> encryptRClone.worker
// must be imported *after* the `window` / `self` polyfills are installed,
// so we load them dynamically in before().
let syncer: any;
let FakeFsEncrypt: any;
let getAllPrevSyncRecordsByVaultAndProfile: any;

const VAULT = "test-vault-id";
const PROFILE = "test-profile-id";

const MAGIC_PREFIX = "U2FsdGVkX"; // openssl-base64 encrypted-name prefix

const baseSettings = (): RemotelySavePluginSettings =>
  ({
    serviceType: "webdav", // avoid s3/dropbox-specific mtime rounding hacks
    password: "",
    encryptionMethod: "openssl-base64",
    syncConfigDir: false,
    syncBookmarks: false,
    syncUnderscoreItems: false,
    ignorePaths: [],
    onlyAllowPaths: [],
    skipSizeLargerThan: -1,
    conflictAction: "keep_newer",
    syncDirection: "bidirectional",
    concurrency: 5,
    protectModifyPercentage: 100, // disabled by default; dedicated test lowers it
    deleteToWhere: "system",
  } as unknown as RemotelySavePluginSettings);

/** direct low-level write into the mock (bypasses FakeFs write flow) */
const put = (
  m: FakeFsMock,
  key: string,
  content: string,
  mtime: number
) => {
  const buf = new TextEncoder().encode(content).buffer as ArrayBuffer;
  m.files.set(key, {
    key,
    keyRaw: key,
    mtimeCli: mtime,
    mtimeSvr: mtime,
    sizeRaw: buf.byteLength,
    size: buf.byteLength,
  });
  m.contents.set(key, buf);
};

const textOf = (buf: ArrayBuffer) =>
  new TextDecoder().decode(new Uint8Array(buf));

const cloneMock = (src: FakeFsMock): FakeFsMock => {
  const dst = new FakeFsMock();
  dst.seed([...src.folders.values()]);
  dst.seed([...src.files.values()]);
  for (const [k, v] of src.contents) {
    dst.contents.set(k, v.slice(0));
  }
  return dst;
};

type RunResult = {
  local: FakeFsMock;
  remote: FakeFsMock;
  db: any;
  steps: number[];
  statusCalls: { step: number; everythingOk: boolean }[];
  errors: Error[];
  syncDone: boolean[];
  plans: Record<string, any>[];
};

const runSync = async (
  local: FakeFsMock,
  remote: FakeFsMock,
  opts: {
    password?: string;
    triggerSource?: string;
    settings?: Partial<RemotelySavePluginSettings>;
    db?: any;
  } = {}
): Promise<RunResult> => {
  const settings = { ...baseSettings(), ...(opts.settings ?? {}) };
  settings.password = opts.password ?? "";
  const db = opts.db ?? newMockInternalDBs();
  const fsEncrypt = new FakeFsEncrypt(
    remote,
    settings.password,
    "openssl-base64"
  );

  const steps: number[] = [];
  const statusCalls: { step: number; everythingOk: boolean }[] = [];
  const errors: Error[] = [];
  const syncDone: boolean[] = [];
  const plans: Record<string, any>[] = [];

  // capture every plan persisted by the syncer
  // insertSyncPlanRecordByVault stores { ts, vaultRandomID, syncPlan: <json string>, ... }
  const origSetItem = db.syncPlansTbl.setItem.bind(db.syncPlansTbl);
  db.syncPlansTbl.setItem = async (k: string, v: any) => {
    plans.push(JSON.parse(v.syncPlan));
    return origSetItem(k, v);
  };

  await syncer(
    local,
    remote,
    fsEncrypt,
    undefined, // profiler
    db,
    (opts.triggerSource ?? "manual") as any,
    PROFILE,
    VAULT,
    ".obsidian",
    settings,
    "test-version",
    async () => undefined, // configSaver
    () => "protected!", // protect percentage error text
    (v: boolean) => syncDone.push(v),
    async (_s: any, step: number) => {
      steps.push(step);
    }, // notify
    async (_s: any, e: Error) => errors.push(e), // errNotify
    async () => undefined, // ribbon
    (_s: any, step: number, everythingOk: boolean) =>
      statusCalls.push({ step, everythingOk }),
    undefined // callbackSyncProcess
  );

  return { local, remote, db, steps, statusCalls, errors, syncDone, plans };
};

const lastDecisionOf = (run: RunResult, key: string): string | undefined => {
  const plan = run.plans[run.plans.length - 1];
  return plan?.[key]?.decision;
};

describe("Syncer integration (in-memory mock fs + mock db)", () => {
  before(async () => {
    (global as any).window = { crypto: webcrypto } as any;
    // misc.ts unixTimeToStr needs moment; provide a minimal formatter
    (global as any).window.moment = (x: number) => ({
      toISOString: (keepOffset?: boolean) => new Date(x).toISOString(),
      format: () => new Date(x).toISOString(),
    });
    // encryptRClone.worker.ts does `const ctx = self as any` at module level
    // encryptRClone.worker.ts does `const ctx = self as any` at module level,
    // and @fyears/rclone-crypt also calls ctx.addEventListener on it.
    (global as any).self = {
      addEventListener: () => undefined,
      dispatchEvent: () => undefined,
      postMessage: () => undefined,
    };
    const syncMod = await import("../src/core/sync");
    syncer = syncMod.syncer;
    const encMod = await import("../src/crypt/fsEncrypt");
    FakeFsEncrypt = encMod.FakeFsEncrypt;
    const dbMod = await import("../src/infra/localdb");
    getAllPrevSyncRecordsByVaultAndProfile =
      dbMod.getAllPrevSyncRecordsByVaultAndProfile;
  });

  it("step 0..8 status flow and isSyncing toggles", async () => {
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    const run = await runSync(local, remote);
    assert.deepEqual(run.steps, [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    assert.deepEqual(run.syncDone, [true, false]);
    assert.deepEqual(run.errors, []);
    assert.ok(run.statusCalls.some((s) => s.step === 8 && s.everythingOk));
  });

  it("first sync pushes local-only files to the remote", async () => {
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    local.seed([{ key: "docs/", keyRaw: "docs/", sizeRaw: 0 }]);
    put(local, "docs/a.md", "hello", 1700000000000);

    const run = await runSync(local, remote);
    assert.deepEqual(run.errors, []);
    assert.deepEqual(remote.fileKeys(), ["docs/a.md"]);
    assert.ok(remote.folderKeys().includes("docs/"));
    assert.equal(textOf(await remote.readFile("docs/a.md")), "hello");
    // folders must be created before files inside them
    const log = remote.callLog.map((x) => x.op);
    const mkdirIdx = log.indexOf("mkdir");
    const writeIdx = log.indexOf("writeFile");
    assert.ok(mkdirIdx >= 0 && mkdirIdx < writeIdx);
    // prev-sync record for the file exists afterwards
    const prev = await getAllPrevSyncRecordsByVaultAndProfile(
      run.db,
      VAULT,
      PROFILE
    );
    assert.ok(prev.some((e: any) => e.key === "docs/a.md"));
  });

  it("first sync pulls remote-only files to the local vault", async () => {
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    remote.seed([{ key: "r.md", keyRaw: "r.md", sizeRaw: 14 }]);
    put(remote, "r.md", "remote content", 1700000000000);

    const run = await runSync(local, remote);
    assert.deepEqual(run.errors, []);
    assert.deepEqual(local.fileKeys(), ["r.md"]);
    assert.equal(textOf(await local.readFile("r.md")), "remote content");
    assert.equal(lastDecisionOf(run, "r.md"), "remote_is_created_then_pull");
  });

  it("local modification is pushed on the second run", async () => {
    const db = newMockInternalDBs();
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    put(local, "a.md", "v1", 1700000000000);
    put(remote, "a.md", "v1", 1700000000000);

    // run 1: equal, establishes prev-sync baseline
    const run1 = await runSync(local, remote, { db });
    assert.deepEqual(run1.errors, []);
    assert.equal(lastDecisionOf(run1, "a.md"), "equal");

    // run 2: local edited with newer mtime
    put(local, "a.md", "v2", 1700000900000);
    const run2 = await runSync(local, remote, { db });
    assert.deepEqual(run2.errors, []);
    assert.equal(lastDecisionOf(run2, "a.md"), "local_is_modified_then_push");
    assert.equal(textOf(await remote.readFile("a.md")), "v2");
  });

  it("remote modification is pulled on the second run (keep_newer)", async () => {
    const db = newMockInternalDBs();
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    put(local, "a.md", "v1", 1700000000000);
    put(remote, "a.md", "v1", 1700000000000);
    await runSync(local, remote, { db });

    put(remote, "a.md", "v2-remote", 1700000900000);
    const run2 = await runSync(local, remote, { db });
    assert.deepEqual(run2.errors, []);
    assert.equal(lastDecisionOf(run2, "a.md"), "remote_is_modified_then_pull");
    assert.equal(textOf(await local.readFile("a.md")), "v2-remote");
  });

  it("local deletion propagates to the remote", async () => {
    const db = newMockInternalDBs();
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    put(local, "keep.md", "k", 1700000000000);
    put(local, "doomed.md", "d", 1700000000000);
    put(remote, "keep.md", "k", 1700000000000);
    put(remote, "doomed.md", "d", 1700000000000);
    await runSync(local, remote, { db });

    await local.rm("doomed.md");
    const run2 = await runSync(local, remote, { db });
    assert.deepEqual(run2.errors, []);
    assert.equal(
      lastDecisionOf(run2, "doomed.md"),
      "local_is_deleted_thus_also_delete_remote"
    );
    assert.deepEqual(remote.fileKeys(), ["keep.md"]);
  });

  it("dry run writes nothing but still builds a plan", async () => {
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    put(local, "new.md", "brand new", 1700000000000);

    const run = await runSync(local, remote, { triggerSource: "dry" });
    assert.deepEqual(run.errors, []);
    assert.deepEqual(remote.fileKeys(), []);
    assert.ok(run.plans.length >= 1);
    assert.equal(lastDecisionOf(run, "new.md"), "local_is_created_then_push");
  });

  it("protectModifyPercentage aborts before writing anything", async () => {
    // baseline: 10 identical files on both sides
    const db = newMockInternalDBs();
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    for (let i = 0; i < 10; ++i) {
      put(local, `f${i}.md`, `content ${i}`, 1700000000000);
      put(remote, `f${i}.md`, `content ${i}`, 1700000000000);
    }
    const run1 = await runSync(local, remote, { db });
    assert.deepEqual(run1.errors, []);

    // modify 6 of 10 locally -> 60% > 50% threshold, must abort
    for (let i = 0; i < 6; ++i) {
      put(local, `f${i}.md`, `edited ${i}`, 1700000900000);
    }
    const run2 = await runSync(local, remote, {
      db,
      settings: { protectModifyPercentage: 50 },
    });
    assert.equal(run2.errors.length, 1);
    assert.ok(run2.errors[0].message.includes("protected!"));
    // the abort happens before any write, so remote stays at the baseline
    assert.equal(textOf(await remote.readFile("f0.md")), "content 0");
    assert.ok(run2.syncDone[run2.syncDone.length - 1] === false);
  });

  it("three upload errors trip the circuit breaker and abort the level", async () => {
    const local = new FakeFsMock();
    const remote = new FakeFsMock();
    for (let i = 0; i < 6; ++i) {
      put(local, `f${i}.md`, `content ${i}`, 1700000000000 + i);
    }
    remote.injectFailure("writeFile", 3); // calls 4..6 fail => 3 errors

    const run = await runSync(local, remote);
    assert.equal(run.errors.length, 1);
    assert.ok((run.errors[0] as any).errors, "should be an AggregateError");
    // exactly the first three uploads made it through
    assert.deepEqual(remote.fileKeys().length, 3);
  });

  it("encrypted round-trip: push with password, pull plaintext back", async () => {
    // phase 1: push an encrypted file
    const local1 = new FakeFsMock();
    const remote1 = new FakeFsMock();
    put(local1, "secret.md", "top secret", 1700000000000);
    const run1 = await runSync(local1, remote1, { password: "pw" });
    assert.deepEqual(run1.errors, []);

    // remote stores an encrypted name, not the plaintext one
    const encKeys = remote1.fileKeys();
    assert.equal(encKeys.length, 1);
    assert.ok(encKeys[0].startsWith(MAGIC_PREFIX));
    const rawOnRemote = textOf(await remote1.readFile(encKeys[0]));
    assert.ok(!rawOnRemote.includes("top secret"));

    // phase 2: a "second device" pulls it back into plaintext
    const remote2 = cloneMock(remote1);
    const local2 = new FakeFsMock();
    const run2 = await runSync(local2, remote2, { password: "pw" });
    assert.deepEqual(run2.errors, []);
    assert.deepEqual(local2.fileKeys(), ["secret.md"]);
    assert.equal(textOf(await local2.readFile("secret.md")), "top secret");
  });
});
