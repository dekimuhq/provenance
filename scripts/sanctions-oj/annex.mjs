// Parse the listing annexes of a consolidated EU restrictive-measures regulation (Cellar XHTML)
// into entries: { regime, annex, no, names[], dob[], listedOn, lineage }.
//
// The consolidated text is documentation only (EUR-Lex: "no legal effect"); this parser reads the
// base that amending acts are layered on (see build.mjs). Layout assumed, checked on Reg. 269/2014:
//   <h/p>ANNEX I</h/p> ... <table> header row: Name | Identifying information | Reasons | Date of listing
//   a row of one cell holding <p class="modref"><a href=".../celex/32025R0527" title="...">▼M105</a></p>
//   precedes every block of entries it touched; entry rows start with a number cell ("1.").
// The first paragraph of the name cell is the primary name, the others are aliases.

export const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

const strip = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()

/** Text of each <p> in a cell (falls back to the whole cell text). */
export function paragraphs(cellHtml) {
  const ps = [...cellHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((m) => strip(m[1])).filter(Boolean)
  if (ps.length) return ps
  const t = strip(cellHtml)
  return t ? [t] : []
}

function cellsOf(rowHtml) {
  return [...rowHtml.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)].map((m) => ({ attrs: m[1], html: m[2] }))
}

/** Split name-cell paragraphs into primary + aliases, dropping markup like "(Cyrillic)" only wrappers. */
export function namesFrom(paras) {
  const out = []
  for (const p of paras) {
    const t = p.replace(/^(a\.k\.a\.?|alias|f\.k\.a\.?|n\.k\.a\.?)[:\s]+/i, "").trim()
    if (!t || /^\(deleted\)$/i.test(t)) continue
    // "Latin form (Cyrillic form)": keep both, the matcher normalises scripts separately.
    out.push(t)
    const m = t.match(/^(.*?)\s*\(([^()]{3,})\)\s*$/)
    if (m && m[1] && m[2] && /[^\x00-\x7f]/.test(m[2])) out.push(m[1].trim(), m[2].trim())
  }
  return [...new Set(out)]
}

const DOB = /(?:DOB|Date of birth)\s*:?\s*([^;\n]+)/i

/**
 * @param {string} html consolidated XHTML
 * @param {{regime: string}} opts
 * @returns {{entries: object[], tables: number, deletedMarkers: number}}
 */
export function parseAnnexes(html, { regime }) {
  // Cut the document into annex segments at headings like "ANNEX I" so a table is attributed to its annex.
  const marks = [...html.matchAll(/>\s*ANNEX\s+([IVXLC]+[A-Z]?)\s*</g)].map((m) => ({ at: m.index, annex: m[1] }))
  const entries = []
  let tables = 0
  const perAnnex = {}
  let deletedMarkers = 0
  for (const t of html.matchAll(/<table\b[\s\S]*?<\/table>/gi)) {
    const tableHtml = t[0]
    const rows = [...tableHtml.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].map((r) => r[0])
    const headIdx = rows.findIndex((r) => /<p[^>]*>\s*Name\s*<\/p>/i.test(r))
    if (headIdx < 0) continue
    tables++
    const head = cellsOf(rows[headIdx]).map((c) => strip(c.html).toLowerCase())
    const col = (re) => head.findIndex((h) => re.test(h))
    const iName = col(/^name/)
    const iInfo = col(/^identifying/)
    const iDate = col(/^date of listing/)
    // Header may carry an empty leading cell for the entry number.
    const annex = [...marks].reverse().find((m) => m.at < t.index)?.annex ?? "?"
    // One annex can hold several tables (persons, then entities) that each restart at 1.
    const tableNo = (perAnnex[annex] = (perAnnex[annex] ?? 0) + 1)
    let lineage = null
    for (const r of rows.slice(headIdx + 1)) {
      const cells = cellsOf(r)
      if (cells.length === 1 || /class="modref"/.test(r)) {
        const a = r.match(/celex\/([0-9A-Z]+)"[^>]*title="([^"]*)"[^>]*>\s*(▼[A-Z]\d+)/)
        if (a) lineage = { celex: a[1], note: a[2], marker: a[3] }
        else if (/▼/.test(r)) lineage = { celex: null, note: "", marker: strip(r).match(/▼\S+/)?.[0] ?? "▼" }
        continue
      }
      const noText = strip(cells[0]?.html ?? "")
      if (!/^\(?[0-9a-z]{1,4}[.)]?\)?$/i.test(noText) && !/^\d+\.?$/.test(noText)) continue
      const nameCell = cells[iName]
      if (!nameCell) continue
      const paras = paragraphs(nameCell.html)
      if (paras.some((p) => /^\(deleted\)$/i.test(p))) {
        deletedMarkers++
        continue
      }
      const names = namesFrom(paras)
      if (!names.length) continue
      const info = iInfo >= 0 && cells[iInfo] ? paragraphs(cells[iInfo].html) : []
      const dob = info.flatMap((p) => (p.match(DOB) ? [p.match(DOB)[1].trim()] : []))
      const listedOn = iDate >= 0 && cells[iDate] ? strip(cells[iDate].html) : ""
      entries.push({
        regime,
        annex,
        table: tableNo,
        no: noText.replace(/[.)(]/g, ""),
        names,
        dob,
        listedOn,
        lineage,
      })
    }
  }
  return { entries, tables, deletedMarkers }
}
