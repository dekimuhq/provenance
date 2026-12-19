# provenance

Dated, hashed snapshots of the public sources the Dekimu ecosystem depends on, kept in one place so anyone can check what a source said on a given day.

- `sources.public.json` lists what we snapshot, how often, and under which licence.
- `manifest/<source>.jsonl` is append-only: one row (URL, time, SHA-256, size, headers) each time a file's bytes change. It is never rewritten.
- `scripts/fetch.mjs` does the fetching: one request per second, a plain user agent, no credentials.

Bytes are kept as the latest copy plus one previous. The manifest keeps every hash, so an old version can still be checked against its hash if someone holds a copy.

## Check a file

```sh
sha256sum eurofxref-hist.xml
grep <that-hash> manifest/ecb-fx.jsonl
```

## Run it

```sh
node scripts/fetch.mjs --check   # validate sources.public.json, no network
node scripts/fetch.mjs           # fetch everything, append changed files to the manifest
```

Needs Node 22 or newer. No dependencies.

## Scope

Open-reuse sources only (EU, government and public-register data). A source with `licenceChecked: false` is fetched and hashed, but its bytes are not republished until the licence is confirmed. Copyrighted vendor pages are not listed here.

## Licence

Code: Apache-2.0. Each snapshot keeps the licence of its source, recorded in `sources.public.json`.
