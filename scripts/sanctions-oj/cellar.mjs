// Minimal Cellar (Publications Office) client: SPARQL + document fetch. One request per second,
// plain user agent, no credentials (same politeness rules as scripts/fetch.mjs).
const UA = "dekimu-provenance/0.1 (+https://github.com/dekimuhq/provenance)"
const SPARQL = "https://publications.europa.eu/webapi/rdf/sparql"
let last = 0
async function pace() {
  const wait = last + 1000 - Date.now()
  if (wait > 0) await new Promise((r) => setTimeout(r, wait))
  last = Date.now()
}

export async function sparql(query) {
  await pace()
  const res = await fetch(SPARQL, {
    method: "POST",
    headers: { "user-agent": UA, accept: "application/sparql-results+json", "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ query }),
    signal: AbortSignal.timeout(90_000),
  })
  if (!res.ok) throw new Error(`cellar sparql ${res.status}`)
  const j = await res.json()
  return j.results.bindings.map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value])))
}

/** Fetch the XHTML of a CELEX document (English). Returns null when the format does not exist. */
export async function fetchXhtml(celex) {
  await pace()
  const res = await fetch(`https://publications.europa.eu/resource/celex/${celex}`, {
    headers: { "user-agent": UA, accept: "application/xhtml+xml", "accept-language": "eng" },
    redirect: "follow",
    signal: AbortSignal.timeout(120_000),
  })
  if (res.status === 404 || res.status === 406) return null
  if (!res.ok) throw new Error(`cellar ${celex} ${res.status}`)
  return await res.text()
}
