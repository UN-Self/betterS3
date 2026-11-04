# Main Basic Source

## What?

The main basic source code for betterS3 (forked from Remotely Save).

## Layout

The `src` folder is organized into four layers:

```
src/
├── main.ts                  # plugin entry: registers triggers, assembles the FS stack, calls syncer()
├── core/                    # orchestration layer
│   ├── sync.ts              # 8-step sync state machine, plan generation, actual sync execution
│   ├── conflictLogic.ts     # conflict / sync-direction decisions
│   ├── settings.ts          # settings tab UI (all config entry points)
│   └── syncAlgoV3Notice.ts  # sync-algo v3 consent modal
├── adapters/                # remote/local filesystem adapters (all extend FakeFs)
│   ├── fsAll.ts             # the abstract FakeFs contract: walk/stat/readFile/writeFile/rm
│   ├── fsGetter.ts          # factory: dispatch by settings.serviceType
│   ├── fsLocal.ts           # local vault
│   ├── fsS3.ts              # S3-compatible (aws-sdk multipart upload)
│   ├── fsWebdav.ts          # WebDAV
│   ├── fsDropbox.ts         # Dropbox
│   ├── fsOnedrive.ts        # OneDrive
│   ├── fsWebdis.ts          # Webdis (Redis over HTTP)
│   └── fsMock.ts            # mock FS for tests
├── crypt/                   # encryption decorators wrapping any remote adapter
│   ├── fsEncrypt.ts         # transparent FakeFsEncrypt decorator (names + contents)
│   ├── encryptRClone.ts     # default: rclone-compatible crypt, scrypt, worker pool
│   ├── encryptRClone.worker.ts
│   └── encryptOpenSSL.ts    # openssl-compatible: PBKDF2 + AES-CBC
├── infra/                   # shared infrastructure
│   ├── baseTypes.ts         # types + DEFAULT_SETTINGS
│   ├── baseTypesObs.ts      # utils requiring the Obsidian API
│   ├── localdb.ts           # IndexedDB: prev-sync snapshots, sync plans, profiler results
│   ├── misc.ts              # generic helpers
│   ├── i18n.ts              # i18n engine (loads ../langs)
│   ├── profiler.ts          # perf profiling
│   ├── configPersist.ts    # config (de)serialization helpers
│   ├── importExport.ts      # QR import/export of settings
│   ├── metadataOnRemote.ts  # remote metadata JSON
│   ├── copyLogic.ts         # folder-level copy between two FakeFs
│   ├── obsFolderLister.ts   # vault folder listing
│   ├── debugMode.ts         # debug export helpers
│   ├── global.d.ts          # global decls
│   ├── worker.d.ts          # webpack worker module decl
│   └── node-diff3.d.ts      # type decls for node-diff3
└── langs/                   # i18n json resources
```

Dependency direction: `main.ts` → `core` → { `adapters`, `crypt`, `infra` }; `crypt` decorates `adapters`; `infra` is depended on by everyone and depends on nobody (except `langs` data).

## License

The codes or files or subfolders inside the current folder (`src` in the repo), are released under "open source" license: "Apache License, version 2.0".
