# Route 2 corpus run (ruling condition 6)

Screens the same queries with the apps' matcher against the EU FSF copy and against the route-2 `snapshot.json`, and compares the verdicts. Both lists are loaded the way the apps load a stored list (JSON round trip, `parseStoredSnapshot`, `screenAgainst`, threshold 0.85, unchanged).

```sh
# 1. the matcher, bundled once (needs esbuild and zod 4 somewhere on NODE_PATH)
NODE_PATH=<dir>/node_modules esbuild dekimu-packages/packages/sanctions/src/index.ts \
  --bundle --format=esm --platform=node --define:__PKG_VERSION__='"0.6.0"' --outfile=sanctions.bundle.mjs
# 2. a route-2 build (offline from the cache is fine)
node scripts/sanctions-oj/build.mjs --cache <cache> --out <build> --offline
# 3. the run (about 11 minutes; --skip-corpora runs only the census, about 10 seconds)
node scripts/sanctions-oj/corpus/run.mjs --matcher sanctions.bundle.mjs --fsf fsf-20261216-FULL-1_1.csv \
  --snapshot <build>/snapshot.json --lineage <build>/lineage.jsonl --out results.json [--names-out names.json]
```

- **A** 300 FSF name rows drawn with seed 20261222 (a Mulberry32 stream), each exact, UPPER-CASE, with a legal form, word-reversed and with one letter dropped. **B** near-match fixtures, **C** benign names (`fixtures.json`). **D** every 2- and 3-letter acronym plus 3,000 seeded 4-letter ones.
- **Person test (census):** "by name" counts one shared name, and a shared generic alias could hide a lost entity (business-legal N1). `census.person` re-tests every by-name entity: a covering entry must hold the entity's first-listed name or its longest Latin name, or share at least half of its Latin names. Failures are listed by id in `results` and with names in `--names-out` (`personFail`), and each is read by hand. The by-name figure stays beside it.
- **Regime match (N1, 26 Dec):** each person-test failure also carries `regimeMatch`: a covering entry sits in a regime (`2012R0267` …) that at least 3 passing entities of the same FSF programme sit in. The table is learned from the run, not written by hand. A mismatch is the signature of a coincidental cover and is read in the act. `results/2026-12-26-census.json` is a `--skip-corpora` run on the same snapshot as 25 Dec (A to D are empty in it).
- **Results hold no names (26 Dec, review finding):** ids of unnumbered route-2 entries are name slugs, so `--out` replaces `|n:<slug>` by `|n:h<10 hex of sha256(slug)>`; `--names-out` keeps the real ids. The four earlier result files were rewritten the same way (their history in git still holds the slugs). `meta.harnessSha256` is the hash of this script, so a stale result shows.
- **N2 regulations (26 Dec):** `census.regulations` lists, for every entity not covered by name (fuzzy + none), every regulation it carries in the FSF file: type (regulation, decision, amendment …), number, CELEX (read from the publication URL), publication date, entry-into-force date and programme, over every `*_Regulation_*` column group of its rows (entity, name alias, address, birth date, …), not `Entity_Regulation_Programme` alone.
- **N4 acronym column (26 Dec):** `D.acronymBrackets.rows` has one row per FSF-only acronym query with `printedInBrackets` (yes/no: the acronym sits in brackets inside a name of a covering route-2 entry, anywhere in the name). Baseline snapshot `2ec3be97…`: 55 queries, 49 entities, 28 yes. With the Alias-column parse fix (`results/2026-12-26-full-parser-alias-column.json`, snapshot `f0d40f57…`): 51 queries, 45 entities, 27 yes; person-test failures 318 → 304.
- **Census:** every FSF entity, not a sample. Covered "by name" = a route-2 entry holds a name whose normalised form equals one of the entity's FSF names; "fuzzy" = only a matcher hit; "none" = neither. Every entity that is not "by name" is read by hand against the Official Journal and the result is kept in the legal record.
- `results/*.json` hold counts and ids only. Names stay in the `--names-out` file, which is not committed here.
- The corpus of 22 Dec lived only in a session scratchpad. This one is a re-creation with the same method and seed, not the same draw: numbers differ from the 22 Dec report for that reason.
- This run does not need the network. It reads the cached acts; a build with an act the cache cannot read (two PDF-only acts on 25 Dec) is refused and writes no snapshot, so the run used a cache copy without those two acts. Neither lists a new person (business-legal read, 25 Dec).
