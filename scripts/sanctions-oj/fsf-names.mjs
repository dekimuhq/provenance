// The set of normalised names an EU FSF CSV carries, for supplement.mjs's name-absence rule (an entry whose names the FSF file
// lacks is screened from the supplement whatever its act date). Same name fields and same `normaliseName` as the apps' list, so
// "the FSF carries it" here means what it means when an app expires a supplement row.
import { normaliseName } from "./normalise.mjs"

/** `;`-delimited, `"`-quoted CSV → array of objects keyed by the header row. */
function parseCsv(text) {
  const rows = []
  let row = [], field = "", q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"') (text[i + 1] === '"' ? ((field += '"'), i++) : (q = false))
      else field += c
    } else if (c === '"') q = true
    else if (c === ";") (row.push(field), (field = ""))
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      field = ""
      if (row.length > 1 || row[0] !== "") rows.push(row)
      row = []
    } else field += c
  }
  if (field || row.length) rows.push([...row, field])
  const [h, ...rest] = rows
  return rest.map((r) => Object.fromEntries(h.map((k, i) => [k, (r[i] ?? "").trim()])))
}

/** @returns {{names: Set<string>, rows: number}} rows = CSV rows read (a sanity figure, not names). */
export function fsfNameSet(csvText) {
  const rows = parseCsv(csvText.replace(/^\uFEFF/, ""))
  const names = new Set()
  for (const r of rows) {
    const name = r.NameAlias_WholeName || [r.NameAlias_FirstName, r.NameAlias_MiddleName, r.NameAlias_LastName].filter(Boolean).join(" ")
    const n = name && normaliseName(name)
    if (n) names.add(n)
  }
  return { names, rows: rows.length }
}
