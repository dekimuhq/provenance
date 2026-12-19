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

/** Council/Commission acts on restrictive measures published since `since` (YYYY-MM-DD), newest last. */
export async function actsSince(since, refs) {
  const rows = await sparql(`PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT DISTINCT ?celex ?date ?title WHERE {
  ?w cdm:resource_legal_id_celex ?celex . ?w cdm:work_date_document ?date .
  ?e cdm:expression_belongs_to_work ?w ; cdm:expression_uses_language <http://publications.europa.eu/resource/authority/language/ENG> ; cdm:expression_title ?title .
  FILTER(?date >= "${since}"^^<http://www.w3.org/2001/XMLSchema#date> && REGEX(STR(?celex),"^3[0-9]{4}R[0-9]{4}$") && (CONTAINS(?title,"restrictive measures") || CONTAINS(?title,"Iraq")) && REGEX(?title,"^(Council|Commission)"))
} ORDER BY ?date LIMIT 5000`)
  return rows.filter((r) => refs.some((x) => r.title.includes(x)) && !/Corrigendum/i.test(r.title))
}

/** OJ publication date, entry-into-force date and ELI per CELEX (one query). */
export async function actMeta(celexes) {
  if (!celexes.length) return {}
  const rows = await sparql(`PREFIX cdm: <http://publications.europa.eu/ontology/cdm#>
SELECT DISTINCT ?celex ?oj ?oj2 ?eif ?eli WHERE {
  ?w cdm:resource_legal_id_celex ?celex . FILTER(STR(?celex) IN (${celexes.map((c) => `"${c}"`).join(",")}))
  OPTIONAL { ?w cdm:official-journal-act_date_publication ?oj } OPTIONAL { ?w cdm:resource_legal_published_in_official-journal ?oji . ?oji cdm:publication_general_date_publication ?oj2 } OPTIONAL { ?w cdm:resource_legal_date_entry-into-force ?eif } OPTIONAL { ?w cdm:resource_legal_eli ?eli }
}`)
  return Object.fromEntries(rows.map((r) => [r.celex, { ojDate: r.oj ?? r.oj2 ?? null, effective: r.eif ?? null, eli: r.eli ?? null }]))
}
