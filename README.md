# provenance

Dated, hashed snapshots of the public sources the Dekimu ecosystem depends on, kept in one place so anyone can check what a source said on a given day.

- `sources.public.json` lists what we snapshot, how often, and under which licence.
- `manifest/<source>.jsonl` is append-only: one row (URL, time, SHA-256, size, headers) each time a file's bytes change. It is never rewritten.
- `scripts/fetch.mjs` does the fetching: one request per second, a plain user agent, no credentials.

Bytes are kept as the latest copy plus one previous (`<name>` and `<name>.prev`). The manifest keeps every hash, so an old version can still be checked against its hash if someone holds a copy.

A daily workflow (`snapshot.yml`) does the fetching, except for sources pinned to a box with `"runner"` in `sources.public.json` (the vendor DPAs and the DPF list). Those are fetched by a systemd timer on our own machine (`deploy/`), which keeps their bytes locally and pushes only the hash rows. Reason: GitHub's runners and a home connection get different variants of some vendor pages (Stripe), so two fetch paths wrote rows that were not changes in the document. It commits new manifest rows to `main`, and republishes the bytes of licence-checked sources as one rewritten commit on the `snapshots` branch, so the repo never grows by more than two copies of each file. `NOTICE.md` on that branch gives the source, terms and attribution of each.

## Check a file

```sh
sha256sum eurofxref-hist.xml
grep <that-hash> manifest/ecb-fx.jsonl
```

## Run it

```sh
node scripts/fetch.mjs --check   # validate sources.public.json, no network
node scripts/fetch.mjs           # fetch everything, append changed files to the manifest
node scripts/fetch.mjs --runner minipc-1   # only the sources pinned to that box (default run skips them)
node scripts/fetch.mjs --fill    # also write bytes that are unchanged but missing locally
node scripts/publish.mjs         # keep only licence-checked sources in out/ (what the workflow publishes)
```

Needs Node 22 or newer. No dependencies.

## Scope

Two kinds of source. Open-reuse sources (EU, government and public-register data) have `licenceChecked: true`, with the terms' URL and the date we read them, and their bytes are republished. Everything else is `licenceChecked: false`: fetched and hashed, bytes not republished. That covers the vendor data processing agreements (copyrighted) and the California data broker CSV (it lists contact names and emails). For those, the published hash is the evidence: anyone holding a copy of the page can check it against the manifest.

The EU acts are the Official Journal originals by CELEX number, not consolidated versions. Which formats exist depends on the act's age, so a missing PDF or XHTML is logged as `absent`, and only an act with neither fails the run.

To add an EU act, add its CELEX number to `eurlex-cellar` in `sources.public.json`.

## Licence

Code: Apache-2.0. Each snapshot keeps the licence of its source, recorded in `sources.public.json`.
