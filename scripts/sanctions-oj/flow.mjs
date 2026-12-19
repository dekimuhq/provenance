// Parse listing annexes that are NOT tables: numbered heading paragraphs followed by "Label: value"
// paragraphs (Sudan, CAR, Iraq IV, Afghanistan, ...), or "— Name (alias ...). Address: ..." dash lists
// (Reg. 881/2002 ISIL/Al-Qaida). Same entry shape as annex.mjs so build.mjs treats both alike.
import { decode } from "./annex.mjs"

const strip = (s) => decode(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()

// Annex headings that list persons/entities; goods, equipment, authorities, countries etc. are not.
const PERSON = /person|entit|individual|bod(?:y|ies)|undertaking|group|organisation/i
const NOT_PERSON = /good|equipment|software|countr|vessel|port|airport|zone|crypto|item|technolog|product|authorit|aircraft|material|firearm|arms/i

const ALIAS_LEAD = /\s*\(\s*(?:alias|a\.k\.a\.?|f\.k\.a\.?|n\.k\.a\.?|also known as)\b\s*:?/i
const STOP = /\s+(?:Name \(original script\)|Name:|Title:|Date of birth|Date of designation|Designation:|Address|Other information|Place of birth|Nationality|Passport|DOB|POB|Born|Grounds)/i

/** "Name (alias a) X b) Y)." → { name, aliases } */
export function splitHead(head) {
  let h = head.replace(/^NAME:\s*/i, "").trim()
  let aliasText = ""
  const a = h.match(ALIAS_LEAD)
  if (a) {
    // alias block runs to the parenthesis that closes the one we matched
    let depth = 1
    let i = a.index + a[0].length
    const start = i
    for (; i < h.length && depth > 0; i++) {
      if (h[i] === "(") depth++
      else if (h[i] === ")") depth--
    }
    aliasText = h.slice(start, depth === 0 ? i - 1 : i)
    h = (h.slice(0, a.index) + " " + h.slice(i)).trim()
  }
  const s = h.match(STOP)
  const name = (s ? h.slice(0, s.index) : h).replace(/[.\s]+$/, "").trim()
  const aliases = aliasText
    .split(/(?:^|\s)\(?[a-z]\)\s+|;\s*/i)
    .map((x) => x.replace(/^[\s:,]+|[\s.,;]+$/g, "").trim())
    .filter((x) => x.length > 1)
  return { name, aliases }
}

const LABELLED = /^(alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|name \(original script\)|original script|name in original script)\s*:\s*(.+)$/i
const DOB = /(?:DOB|Date of birth(?:\/place of birth)?)\s*(?:\([^)]*\))?\s*:?\s*([^;]+)/i

export function parseFlow(html, { regime }) {
  const entries = []
  const annexesSeen = []
  for (const part of html.split(/<div id="anx_/).slice(1)) {
    const id = part.slice(0, part.indexOf('"'))
    const title = strip((part.match(/class="title-annex-2"[^>]*>([\s\S]*?)<\/p>/) ?? [, ""])[1])
    if (!PERSON.test(title) || NOT_PERSON.test(title)) continue
    if (/<p[^>]*>\s*(?:<[^>]+>\s*)*Names?\b/i.test(part) && /<table\b/i.test(part)) continue // table layout: annex.mjs
    const items = []
    for (const m of part.matchAll(/<p class="([^"]*)"[^>]*>([\s\S]*?)<\/p>|<div class="grid-container grid-list">\s*<div class="list grid-list-column-1">\s*<span>—\s*<\/span>\s*<\/div>\s*<div class="grid-list-column-2">\s*<div class="list">([\s\S]*?)<\/div>/g)) {
      if (m[3] !== undefined) {
        items.push({ kind: "dash", text: strip(m[3]) })
      } else if (m[1] === "modref") {
        const a = m[2].match(/celex\/([0-9A-Z()%]+)"[^>]*title="([^"]*)"[^>]*>\s*(▼[A-Z]\d+)/)
        items.push({ kind: "mark", lineage: a ? { celex: a[1], note: a[2], marker: a[3] } : { celex: null, note: "", marker: strip(m[2]).match(/▼\S+/)?.[0] ?? "▼" } })
      } else items.push({ kind: "p", cls: m[1], text: strip(m[2]) })
    }
    let lineage = null
    let cur = null
    let ordinal = 0
    const flush = () => {
      if (!cur) return
      const { name, aliases } = splitHead(cur.head)
      const names = [name]
      const dob = []
      for (const b of cur.body) {
        const l = b.match(LABELLED)
        if (l) for (const v of l[2].split(/;/)) names.push(v.replace(/^[\s:]+|[\s.]+$/g, ""))
        const d = b.match(DOB)
        if (d) dob.push(d[1].trim())
      }
      const d0 = cur.head.match(DOB)
      if (d0) dob.push(d0[1].trim())
      const uniq = [...new Set([...names, ...aliases].map((x) => x.trim()).filter((x) => x && !/^\(?deleted\)?$/i.test(x)))]
      if (name && uniq.length) entries.push({ regime, annex: id, table: 0, no: cur.no, names: uniq, dob, listedOn: "", lineage: cur.lineage })
      cur = null
    }
    for (const it of items) {
      if (it.kind === "mark") {
        flush()
        lineage = it.lineage
      } else if (it.kind === "dash") {
        flush()
        if (it.text) {
          cur = { no: `d${++ordinal}`, head: it.text, body: [], lineage }
          flush()
        }
      } else {
        const n = it.text.match(/^\(?(\d{1,4})[.)]\s*(\S.*)$/)
        if (n && /title-gr-seq-level|norm/.test(it.cls)) {
          flush()
          cur = { no: n[1], head: n[2], body: [], lineage }
        } else if (cur) cur.body.push(it.text)
      }
    }
    flush()
    annexesSeen.push(id)
  }
  return { entries, annexes: annexesSeen }
}
