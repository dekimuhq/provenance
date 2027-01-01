#!/usr/bin/env node
// Fetch every source in sources.public.json, hash it, and append a manifest row
// ONLY when the bytes changed. Bytes go to out/<id>/<name> (gitignored; publishing
// is a separate step that keeps the latest copy plus one previous).
//
//   node scripts/fetch.mjs                # fetch everything
//   node scripts/fetch.mjs --only ecb-fx  # one source
//   node scripts/fetch.mjs --fill         # also write bytes that are unchanged but missing from out/
//   node scripts/fetch.mjs --due          # scheduled mode: weekly sources only on Mondays (UTC)
//   node scripts/fetch.mjs --check        # validate sources.public.json, no network
//   node scripts/fetch.mjs --runner minipc-1   # only the sources pinned to that runner
//
// A source with `"runner": "<name>"` is fetched only by that runner (so only one network
// path ever sees it). Without --runner the sources that name a runner are skipped; with
// --runner <name> only that runner's sources are fetched.
//
// Exit code 1 if any file failed to fetch or the sources file is invalid.

import { createHash } from "node:crypto"
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const UA = "dekimu-provenance/0.1 (+https://github.com/dekimuhq/provenance)"
const DELAY_MS = 1000 // one request per second per run: these are public institutions' servers

const args = process.argv.slice(2)
const checkOnly = args.includes("--check")
const due = args.includes("--due")
const fill = args.includes("--fill")
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null
const runner = args.includes("--runner") ? args[args.indexOf("--runner") + 1] : null
if (args.includes("--runner") && !/^[a-z0-9-]+$/.test(runner ?? "")) {
  console.error("--runner needs a name (a-z, 0-9, -)")
  process.exit(1)
}

const { sources: raw } = JSON.parse(await readFile(join(ROOT, "sources.public.json"), "utf8"))

// A source may list `celex` numbers instead of files: each becomes the Official Journal
// original as PDF and as XHTML, fetched from the Publications Office (Cellar).
const sources = raw.map((s) => {
  if (!s.celex) return s
  const files = [...(s.files ?? [])]
  for (const c of s.celex) {
    const url = `https://publications.europa.eu/resource/celex/${c}`
    // Which formats exist depends on the act's age (old directives: no XHTML; 2024+ acts: PDF/A-2a),
    // so each file tries its variants in order and a format that does not exist is not an error.
    const pdf = ["application/pdf;type=pdfa1a", "application/pdf;type=pdfa2a", "application/pdf;type=pdfa1b"]
    files.push({ name: `${c}.pdf`, url, accept: pdf, acceptLanguage: "eng", celex: c })
    files.push({ name: `${c}.xhtml`, url, accept: ["application/xhtml+xml", "text/html"], acceptLanguage: "eng", celex: c })
  }
  return { ...s, files }
})

function validate() {
  const errors = []
  const ids = new Set()
  for (const s of sources) {
    if (!/^[a-z0-9-]+$/.test(s.id ?? "")) errors.push(`bad id: ${s.id}`)
    if (ids.has(s.id)) errors.push(`duplicate id: ${s.id}`)
    ids.add(s.id)
    if (s.runner !== undefined && !/^[a-z0-9-]+$/.test(s.runner)) errors.push(`${s.id}: bad runner ${s.runner}`)
    for (const k of ["title", "cadence", "licence"]) if (!s[k]) errors.push(`${s.id}: missing ${k}`)
    if (!["daily", "weekly"].includes(s.cadence)) errors.push(`${s.id}: cadence must be daily or weekly`)
    if (typeof s.licenceChecked !== "boolean") errors.push(`${s.id}: licenceChecked must be boolean`)
    if (s.licenceChecked && !(/^https:\/\//.test(s.licenceUrl ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(s.licenceCheckedOn ?? "")))
      errors.push(`${s.id}: licenceChecked needs licenceUrl (https) and licenceCheckedOn (YYYY-MM-DD)`)
    const names = new Set()
    for (const f of s.files ?? []) {
      if (!/^[A-Za-z0-9._-]+$/.test(f.name ?? "")) errors.push(`${s.id}: bad file name ${f.name}`)
      if (names.has(f.name)) errors.push(`${s.id}: duplicate file name ${f.name}`)
      names.add(f.name)
      if (!/^https:\/\//.test(f.url ?? "")) errors.push(`${s.id}/${f.name}: url must be https`)
      if (f.normalise !== undefined && f.normalise !== "html-text") errors.push(`${s.id}/${f.name}: normalise must be "html-text"`)
      if (f.method && !["GET", "POST"].includes(f.method)) errors.push(`${s.id}/${f.name}: method must be GET or POST`)
    }
    for (const c of s.celex ?? []) if (!/^3\d{4}[A-Z]\d{4}$/.test(c)) errors.push(`${s.id}: bad CELEX ${c}`)
    if (new Set(s.celex ?? []).size !== (s.celex ?? []).length) errors.push(`${s.id}: duplicate CELEX`)
    if (!s.files?.length) errors.push(`${s.id}: no files`)
  }
  return errors
}

const errors = validate()
if (errors.length) {
  console.error(errors.join("\n"))
  process.exit(1)
}
if (checkOnly) {
  console.log(`ok: ${sources.length} sources, ${sources.reduce((n, s) => n + s.files.length, 0)} files`)
  process.exit(0)
}

async function lastRows(id) {
  try {
    const rows = (await readFile(join(ROOT, "manifest", `${id}.jsonl`), "utf8")).trim().split("\n").filter(Boolean)
    const latest = new Map()
    for (const r of rows) {
      const row = JSON.parse(r)
      latest.set(row.name, row)
    }
    return latest
  } catch {
    return new Map()
  }
}

// For a page whose raw bytes flap on content that is not the text (Next.js RSC chunk order),
// `"normalise": "html-text"` compares the visible text instead: scripts, styles and tags dropped,
// whitespace collapsed. The raw bytes are still stored and hashed; the row gains `sha256Text`.
const textHash = (bytes) => {
  const text = bytes
    .toString("utf8")
    .replace(/<script[\s\S]*?<\/script[^>]*>/gi, " ")
    .replace(/<style[\s\S]*?<\/style[^>]*>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  return createHash("sha256").update(text).digest("hex")
}

// Try each Accept value in order (a 4xx moves to the next); one retry on a 5xx or a network error.
async function get(f) {
  const accepts = [].concat(f.accept ?? [null])
  let last
  for (const accept of accepts) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(f.url, {
          method: f.method ?? "GET",
          ...(f.body ? { body: JSON.stringify(f.body) } : {}),
          redirect: "follow",
          signal: AbortSignal.timeout(90_000),
          headers: {
            "user-agent": UA,
            ...(f.body ? { "content-type": "application/json" } : {}),
            ...(accept ? { accept } : {}),
            ...(f.acceptLanguage ? { "accept-language": f.acceptLanguage } : {}),
          },
        })
        if (res.ok) return res
        // GitHub serves its DPA PDF with status 500; accept that only for a file that says so and is really a PDF.
        if (f.allowStatus === res.status && /pdf/.test(res.headers.get("content-type") ?? "")) return res
        last = new Error(`HTTP ${res.status}`)
        if (res.status < 500) break
      } catch (e) {
        last = e
      }
      await new Promise((r) => setTimeout(r, 3000))
    }
  }
  throw last
}

// Which sources this invocation owns: pinned to the named runner, or (no --runner) pinned to none.
const mine = (s) => (runner ? s.runner === runner : !s.runner)

const have = new Set() // celex numbers with at least one format
let failed = 0
let first = true
for (const s of sources) {
  if (only && s.id !== only) continue
  if (!mine(s)) continue
  if (due && s.cadence === "weekly" && new Date().getUTCDay() !== 1) continue
  const prev = await lastRows(s.id)
  for (const f of s.files) {
    if (!first) await new Promise((r) => setTimeout(r, DELAY_MS))
    first = false
    try {
      let res
      try {
        res = await get(f)
      } catch (e) {
        if (f.celex && /HTTP (404|300)/.test(e.message)) {
          console.log(`absent   ${s.id}/${f.name} (no such format)`)
          continue
        }
        throw e
      }
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.length === 0) throw new Error("empty body")
      if (f.celex) have.add(f.celex)
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      const before = prev.get(f.name)
      const sha256Text = f.normalise === "html-text" ? textHash(bytes) : null
      const dest = join(ROOT, "out", s.id, f.name)
      if (sha256Text ? before?.sha256Text === sha256Text : before?.sha256 === sha256) {
        if (fill && !(await stat(dest).catch(() => null))) {
          await mkdir(join(ROOT, "out", s.id), { recursive: true })
          await writeFile(dest, bytes)
          console.log(`filled   ${s.id}/${f.name}`)
        } else console.log(`same     ${s.id}/${f.name}`)
        continue
      }
      await mkdir(join(ROOT, "out", s.id), { recursive: true })
      if (before) await rename(dest, `${dest}.prev`).catch(() => {}) // keep exactly one previous copy
      await writeFile(dest, bytes)
      const row = {
        id: s.id,
        name: f.name,
        url: f.url,
        finalUrl: res.url,
        fetchedAt: new Date().toISOString(),
        sha256,
        ...(sha256Text ? { sha256Text, normalised: "html-text" } : {}),
        size: bytes.length,
        contentType: res.headers.get("content-type"),
        lastModified: res.headers.get("last-modified"),
        etag: res.headers.get("etag"),
      }
      await appendFile(join(ROOT, "manifest", `${s.id}.jsonl`), JSON.stringify(row) + "\n")
      console.log(`${before ? "CHANGED " : "new     "} ${s.id}/${f.name} ${bytes.length}B ${sha256.slice(0, 12)}`)
    } catch (e) {
      failed++
      console.error(`FAILED   ${s.id}/${f.name}: ${e.message}`)
    }
  }
}
// An act with no format at all is a real failure (wrong CELEX, or the Office moved it).
for (const s of sources) {
  if (only && s.id !== only) continue
  if (!mine(s)) continue
  if (due && s.cadence === "weekly" && new Date().getUTCDay() !== 1) continue
  for (const c of s.celex ?? []) {
    if (!have.has(c)) {
      failed++
      console.error(`FAILED   ${s.id}/${c}: no PDF or XHTML available`)
    }
  }
}
process.exit(failed ? 1 : 0)
