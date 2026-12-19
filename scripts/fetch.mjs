#!/usr/bin/env node
// Fetch every source in sources.public.json, hash it, and append a manifest row
// ONLY when the bytes changed. Bytes go to out/<id>/<name> (gitignored; publishing
// is a separate step that keeps the latest copy plus one previous).
//
//   node scripts/fetch.mjs                # fetch everything
//   node scripts/fetch.mjs --only ecb-fx  # one source
//   node scripts/fetch.mjs --check        # validate sources.public.json, no network
//
// Exit code 1 if any file failed to fetch or the sources file is invalid.

import { createHash } from "node:crypto"
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const UA = "dekimu-provenance/0.1 (+https://github.com/dekimuhq/provenance)"
const DELAY_MS = 1000 // one request per second per run: these are public institutions' servers

const args = process.argv.slice(2)
const checkOnly = args.includes("--check")
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null

const { sources } = JSON.parse(await readFile(join(ROOT, "sources.public.json"), "utf8"))

function validate() {
  const errors = []
  const ids = new Set()
  for (const s of sources) {
    if (!/^[a-z0-9-]+$/.test(s.id ?? "")) errors.push(`bad id: ${s.id}`)
    if (ids.has(s.id)) errors.push(`duplicate id: ${s.id}`)
    ids.add(s.id)
    for (const k of ["title", "cadence", "licence"]) if (!s[k]) errors.push(`${s.id}: missing ${k}`)
    if (typeof s.licenceChecked !== "boolean") errors.push(`${s.id}: licenceChecked must be boolean`)
    const names = new Set()
    for (const f of s.files ?? []) {
      if (!/^[A-Za-z0-9._-]+$/.test(f.name ?? "")) errors.push(`${s.id}: bad file name ${f.name}`)
      if (names.has(f.name)) errors.push(`${s.id}: duplicate file name ${f.name}`)
      names.add(f.name)
      if (!/^https:\/\//.test(f.url ?? "")) errors.push(`${s.id}/${f.name}: url must be https`)
    }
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

let failed = 0
let first = true
for (const s of sources) {
  if (only && s.id !== only) continue
  const prev = await lastRows(s.id)
  for (const f of s.files) {
    if (!first) await new Promise((r) => setTimeout(r, DELAY_MS))
    first = false
    try {
      const res = await fetch(f.url, {
        redirect: "follow",
        signal: AbortSignal.timeout(90_000),
        headers: {
          "user-agent": UA,
          ...(f.accept ? { accept: f.accept } : {}),
          ...(f.acceptLanguage ? { "accept-language": f.acceptLanguage } : {}),
        },
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      if (bytes.length === 0) throw new Error("empty body")
      const sha256 = createHash("sha256").update(bytes).digest("hex")
      const before = prev.get(f.name)
      if (before?.sha256 === sha256) {
        console.log(`same     ${s.id}/${f.name}`)
        continue
      }
      await mkdir(join(ROOT, "out", s.id), { recursive: true })
      await writeFile(join(ROOT, "out", s.id, f.name), bytes)
      const row = {
        id: s.id,
        name: f.name,
        url: f.url,
        finalUrl: res.url,
        fetchedAt: new Date().toISOString(),
        sha256,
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
process.exit(failed ? 1 : 0)
