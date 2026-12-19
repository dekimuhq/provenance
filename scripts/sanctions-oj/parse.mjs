// Parse the person/entity listing annexes of one consolidated EU restrictive-measures regulation.
// Reads a real tree (html.mjs → items.mjs), so table layouts (269/2014, 765/2006, ...) and numbered
// paragraph or dash layouts (881/2002, 753/2011, 747/2014, ...) go through one entry shape:
//   { regime, annex, table, no, names[], dob[], listedOn, lineage }
// The consolidated text is documentation only (EUR-Lex); build.mjs layers the amending acts on top.
import { findAll, parseHtml, cls, text } from "./html.mjs"
import { flatten } from "./items.mjs"
import { namesFrom } from "./annex.mjs"

// Annex headings: persons/entities are in, goods/equipment/authorities/etc. are out.
const PERSON = /person|entit|individual|bod(?:y|ies)|undertaking|group|organisation|natural|legal/i
const NOT_PERSON = /good|equipment|software|countr|vessel|port\b|ports\b|airport|zone|crypto|item|technolog|product|authorit|aircraft|material|firearm|arms|website|competent|service|transaction|tangible|reference|member state/i

const NAME_COL = /^names?\b|original script|spelling|transliteration/i
const INFO_COL = /identifying|^information/i
const DATE_COL = /date of (?:listing|designation|application)|^date/i
const NUM = /^\(?\s*(\d{1,4}[a-z]?)\s*[.)]?\s*$/i

const ALIAS_LEAD = /\s*\(?\s*(?:alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|n\.k\.a\.?|aka|also known as)\b\s*:?/i
const STOP = /\s+(?:Name \(original script\)|Name in original script|Title:|Date of birth|Date of designation|Date of UN designation|Designation:|Address|Other information|Place of birth|Nationality|National identification|Passport|DOB:|POB:|Born\b|Grounds|Position|Reasons|Registration|Place of registration)/i
const DOB = /(?:DOB|Date of birth(?:\/place of birth)?)\s*(?:\([^)]*\))?\s*:?\s*([^;]+)/i
const LABELLED = /^(alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|also known as|name \(original script\)|original script|name in original script)\s*:\s*(.+)$/i

const clean = (x) => x.replace(/\((?:born|b\.|d\.o\.b|dob)[^)]*\)/gi, "").replace(/^[\s:,;(‘'"“]+|[\s.,;)’'"”]+$/g, "").replace(/\s+/g, " ").trim()

/** "a) X b) Y" / "(a) X, (b) Y" / "X; Y" → ["X","Y"] */
export function splitList(s) {
  const parts = s.split(/(?:^|[\s,;])\(?[a-z]\)\s+|;\s*/i).map(clean).filter((x) => x.length > 1)
  return parts
}

/** "Name (alias a) X b) Y). Address: ..." → { name, aliases } */
export function splitHead(head) {
  let h = head.replace(/^NAME:\s*/i, "").trim()
  const s = h.match(STOP)
  if (s) h = h.slice(0, s.index)
  let aliases = []
  const a = h.match(ALIAS_LEAD)
  if (a) {
    aliases = splitList(h.slice(a.index + a[0].length))
    h = h.slice(0, a.index)
  }
  return { name: clean(h), aliases }
}

function annexTitle(items) {
  const i = items.findIndex((x) => x.k === "p" && /^ANNEX\b/i.test(x.text))
  for (const x of items.slice(i + 1, i + 5)) if (x.k === "p" && x.text) return x.text
  return ""
}

function tableEntries(it, ctx, out) {
  const hdrAt = it.rows.findIndex((r) => !r.mark && r.some((c) => NAME_COL.test(c.text)) && !r.some((c) => /^cn\b|combined nomenclature|\bgood\b|description/i.test(c.text)))
  if (hdrAt < 0 || hdrAt > 3) return false
  const hdr = it.rows[hdrAt].map((c) => c.text)
  const nameCols = hdr.flatMap((h, i) => (NAME_COL.test(h) ? [i] : []))
  const iInfo = hdr.findIndex((h) => INFO_COL.test(h))
  const iDate = hdr.findIndex((h) => DATE_COL.test(h))
  const numCol = nameCols[0] > 0 && !hdr[0].trim() ? 0 : -1
  ctx.table++
  let ord = 0
  for (const r of it.rows.slice(hdrAt + 1)) {
    if (r.mark) {
      ctx.lineage = r.mark
      continue
    }
    if (r.length === 1 && !NAME_COL.test(hdr[0] ?? "")) continue
    const noCell = numCol === 0 ? r[0]?.text ?? "" : ""
    if (numCol === 0 && !NUM.test(noCell)) continue
    const names = [...new Set(nameCols.flatMap((i) => namesFrom(r[i]?.paras ?? [])))]
    if (!names.length) continue
    ord++
    const info = iInfo >= 0 ? r[iInfo]?.paras ?? [] : []
    out.push({
      regime: ctx.regime,
      annex: ctx.annex,
      table: ctx.table,
      no: numCol === 0 ? noCell.replace(/[.)(\s]/g, "") : `r${ord}`,
      names,
      dob: info.flatMap((p) => (p.match(DOB) ? [p.match(DOB)[1].trim()] : [])),
      listedOn: iDate >= 0 ? r[iDate]?.text ?? "" : "",
      lineage: ctx.lineage,
    })
  }
  return true
}

function flowEntries(items, ctx, out) {
  let cur = null
  let ord = 0
  const flush = () => {
    if (!cur) return
    const { name, aliases } = splitHead(cur.head)
    const names = [name, ...aliases]
    const dob = []
    for (const b of cur.body) {
      const l = b.match(LABELLED)
      if (l) names.push(...splitList(l[2]))
      const d = b.match(DOB)
      if (d) dob.push(d[1].trim())
    }
    const d0 = cur.head.match(DOB)
    if (d0) dob.push(d0[1].trim())
    const uniq = [...new Set(names.map(clean).filter((x) => x && !/^\(?deleted\)?$/i.test(x)))]
    if (name && uniq.length) out.push({ regime: ctx.regime, annex: ctx.annex, table: 0, no: cur.no, names: uniq, dob, listedOn: "", lineage: cur.lineage })
    cur = null
  }
  for (const it of items) {
    if (it.k === "mark") {
      flush()
      ctx.lineage = it.lineage
    } else if (it.k === "list") {
      const n = it.no.match(/\(?(\d{1,4})[.)]/)
      flush()
      if (it.text && !/^\(?deleted\)?$/i.test(it.text)) {
        cur = { no: n ? n[1] : `d${++ord}`, head: it.text, body: [], lineage: ctx.lineage }
        flush()
      }
    } else if (it.k === "p") {
      const n = it.text.match(/^\(?(\d{1,4})[.)]\s*(\S.*)$/)
      if (n && /title-gr-seq-level|norm|tbl/.test(it.cls)) {
        flush()
        cur = { no: n[1], head: n[2], body: [], lineage: ctx.lineage }
      } else if (/title-gr-seq-level-1/.test(it.cls) || /^ANNEX\b/i.test(it.text)) flush()
      else if (cur && it.text) cur.body.push(it.text)
    } else if (it.k === "table") flush()
  }
  flush()
}

/** @returns {{entries: object[], annexes: {id:string,title:string,count:number,layout:string}[]}} */
export function parseRegime(html, { regime }) {
  const root = parseHtml(html)
  const entries = []
  const annexes = []
  for (const a of findAll(root, (n) => /^anx_/.test(n.attrs.id ?? ""))) {
    const id = a.attrs.id.slice(4)
    const items = flatten(a)
    const title = annexTitle(items)
    if (NOT_PERSON.test(title) || (title && !PERSON.test(title))) continue
    const ctx = { regime, annex: id, table: 0, lineage: null }
    const before = entries.length
    let layout = "flow"
    const tables = items.filter((x) => x.k === "table")
    let usedTable = false
    for (const t of tables) usedTable = tableEntries(t, ctx, entries) || usedTable
    if (usedTable) layout = "table"
    else flowEntries(items, ctx, entries)
    if (entries.length > before) annexes.push({ id, title, count: entries.length - before, layout })
  }
  return { entries, annexes }
}
