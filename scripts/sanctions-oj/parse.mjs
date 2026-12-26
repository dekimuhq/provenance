// Parse the person/entity listing annexes of one consolidated EU restrictive-measures regulation.
// Reads a real tree (html.mjs → items.mjs), so table layouts (269/2014, 765/2006, ...) and numbered
// paragraph or dash layouts (881/2002, 753/2011, 747/2014, ...) go through one entry shape:
//   { regime, annex, table, no, names[], dob[], listedOn, lineage }
// The consolidated text is documentation only (EUR-Lex); build.mjs layers the amending acts on top.
import { findAll, parseHtml, cls, text } from "./html.mjs"
import { flatten } from "./items.mjs"

// Annex headings: persons/entities are in, goods/equipment/authorities/etc. are out.
const PERSON = /person|entit|individual|bod(?:y|ies)|undertaking|group|organisation|natural|legal/i
const NOT_PERSON = /good|equipment|software|countr|vessel|port\b|ports\b|airport|zone|crypto|item|technolog|product|authorit|aircraft|material|firearm|arms|website|competent|service|transaction|tangible|reference|member state/i

// "Alias" as a whole header is a names column too (2017/1509 Annex XV prints aliases there with no "a.k.a." label).
const NAME_COL = /^names?\b|^alias(?:es)?\b|original script|spelling|transliteration/i
const INFO_COL = /identifying|^information/i
const DATE_COL = /date of (?:listing|designation|application)|^date/i

// Entry-number cell: "12", "(12)", "‘12.", "►C20 174a. ◄", "118 (*1) .", and sub-entries "5. (a)", "7a. (1)", "26.a.", "(a)".
const SUBNO = /^\(?(\d{1,4}[a-z]?)\s*[.)]?\s*(?:\(([a-z0-9]{1,2})\)|\.?([a-z])\.?)?\s*\.?$/i
const numberOf = (cell, parent) => {
  const t = cell.replace(MARKS, " ").replace(/\(\*\s*\d*\)/g, " ").replace(/[‘'’]/g, "").replace(/\s+/g, " ").trim()
  const m = t.match(SUBNO)
  if (m) return { no: m[2] || m[3] ? `${m[1]}.${m[2] || m[3]}` : m[1], parent: m[2] || m[3] ? parent : m[1] }
  const l = t.match(/^\(([a-z])\)\.?$/i) // bare "(a)": a sub-entry of the entry above
  if (l && parent) return { no: `${parent}.${l[1]}`, parent }
  return null
}
const ALIAS_LEAD = /\s*\(?\s*(?:alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|n\.k\.a\.?|aka|also known as)\b\s*:?/i
const STOP = /\s+(?:Name \(original script\)|Name in original script|Title:|Date of birth|Date of designation|Date of UN designation|Designation:|Address|Other information|Place of birth|Nationality|National identification|Passport|DOB:|POB:|Born\b|Grounds|Position|Reasons|Registration|Place of registration|Function:|Original script:|Designation\b|Registered company|Listed pursuant|Passport|Gender|Sex)/i
const DOB = /(?:DOB|Date of birth(?:\/place of birth)?)\s*(?:\([^)]*\))?\s*:?\s*([^;]+)/i
// An "Alias: A, B" / "a.k.a.: A" line printed in the Identifying-information column (2018/1542, 2019/796: no names column carries it). The next data label ends the list.
const INFO_ALIAS = /(?:^|[\s(])(?:alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|also known as)\s*:\s*(.+)$/i
const INFO_LABEL_ONLY = /^\s*(?:alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|also known as)\s*:\s*$/i
const INFO_STOP = /\b(?:Place of|Address|Gender|Dates? of|Nationality|Passport|National (?:ID|identification)|Registration|Function|Other information|Tax|Location|Website|Phone|Telephone|E-?mail|Title|Country|Designation|Rank|Position|Registered|Number|Identification|DOB|POB)\b/
const LABELLED = /^(alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|also known as|name \(original script\)|original script|name in original script)\s*:\s*(.+)$/i

const MARKS = /[▼►◄][A-Z]?\d*/g
const count = (s, ch) => s.split(ch).length - 1
/** Drop trailing ")" only while there are more closing than opening parentheses. */
const unbalancedTail = (s) => {
  let t = s.replace(/[\s.,;]+$/, "")
  while (t.endsWith(")") && count(t, ")") > count(t, "(")) t = t.slice(0, -1).replace(/[\s.,;]+$/, "")
  return t
}
const clean = (x) =>
  unbalancedTail(x.replace(/\)?\s+and the following\b.*$/i, "").replace(/\s*:\s*(?:Location|Address|Other information)\b.*$/i, ""))
    .replace(MARKS, " ")
    .replace(/\((?:born|b\.|d\.o\.b|dob)[^)]*\)/gi, "")
    .replace(/\(\s*\)/g, "")
    .replace(/^[\s:,;.(‘'"“\-–—]+|[\s.,;’'"”]+$/g, "")
    .replace(/(?:\s+(?:n\/a|na))+$/i, "") // "SAADI QADHAFI na na": empty cells of a name table
    .replace(/\s+/g, " ")
    .trim()

const ALIAS_SEP = /\s*[,;(]?\s*\b(?:(?:good|low) quality\s+)?(?:alias(?:es)?|a\.k\.a\.?|f\.k\.a\.?|n\.k\.a\.?|aka|also known as|formerly known as)\b\s*:?\s*/gi
const LANG_TAG = /\(\s*(?:Russian|Cyrillic|Belarusian|Arabic|Farsi|Persian|Korean|Chinese|Hebrew|Greek|Georgian|Armenian|Ukrainian|Hindi|Urdu|Pashto|[A-Z][a-z]+ (?:script|spelling)|original script|name in original script|in original script)\s*:?\s*([^()]*)\)/gi
const PREFIX = /^(?:russian|ukrainian|belarusian|arabic|farsi|persian|korean|chinese|cyrillic|married name|maiden name|original script|name in original script|name \(original script\)|name|names?)\s*:\s*/i

const SLUG_MAX = 150

/** Entry id for an unnumbered entry: the primary name, so it survives re-numbering between consolidations. A repeat in one annex/table gets "#2", "#3". */
export const nameId = (name, seen) => {
  const slug = name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
  // id and aiterms refuse entry ids over 256 characters; this leaves room for the CELEX|annex|table prefix.
  const base = `n:${[...slug].slice(0, SLUG_MAX).join("").replace(/-+$/, "")}`
  const n = (seen.get(base) ?? 0) + 1
  seen.set(base, n)
  return n === 1 ? base : `${base}#${n}`
}

const explodeAll = (xs) => [...new Set(xs.flatMap((x) => explodeName(x)))]

/** One name-ish string → the distinct names it carries (aliases, script variants). */
const INFIX = /^(.*?\S)\s*\(\s*(?:(?:good|low) quality\s+)?(?:a\.k\.a\.?|alias(?:es)?|also known as|or)\s*:?\s+(?![a-z]\)\s)([^()]*)\)\s*([^\s(,;].*)$/i
export function explodeName(s) {
  // "Munir (a.k.a. Mounir, Muneer) ADANOV" / "Fater (or Faater) Institute": the alias list sits inside the name.
  const im = s.replace(MARKS, " ").match(INFIX)
  if (im && !/\b(?:alias|a\.k\.a)/i.test(im[3].slice(0, 12))) {
    const rest = im[3]
    return explodeAll([`${im[1]} ${rest}`, ...im[2].split(/\s*[,;]\s*|\s+or\s+/).filter(Boolean).map((a) => `${a} ${rest}`)])
  }
  const out = []
  const scripts = [] // script variants follow the primary name
  let t = s.replace(MARKS, " ").replace(/^\s*\(?\d{1,4}[.)]\s+(?=\S)/, "")
  t = t.replace(/\b(\d):\s*([^\d:]+?)(?=\s+\d:|$)/g, (_, _n, w) => w + " ").trim() // "1: ABU 2: ZAYD" → "ABU ZAYD"
  t = t.replace(LANG_TAG, (m, g) => {
    if (g.trim()) scripts.push(g.trim())
    return " "
  })
  if (!ALIAS_SEP.test(t) && (/(?:^|\s)\(?[a-z]\)\s+\S/i.test(t) || /;/.test(t))) return explodeAll(splitList(t))
  ALIAS_SEP.lastIndex = 0
  const parts = t.split(ALIAS_SEP)
  for (const [i, part] of parts.entries()) {
    // After "a.k.a." the text is a list: "Norman Spear, Roman Wolf" is two aliases when each side is a full (2+ word) name.
    const commas = (x) => (x.split(/,\s+/).length > 1 && x.split(/,\s+/).every((y) => y.trim().split(/\s+/).length >= 2) ? x.split(/,\s+/) : [x])
    const pieces = i === 0 ? [part] : splitList(part).flatMap(commas)
    for (const pc of pieces) out.push(pc.replace(PREFIX, ""))
  }
  out.push(...scripts)
  return [...new Set(out.map(clean).filter((x) => x.length > 1 && !/^(?:russian|cyrillic|n\/a|na)$/i.test(x) && !/^(?:[a-z]+ )?names?:?$/i.test(x)))]
}

/** "a) X b) Y" / "(a) X, (b) Y" / "X; Y" → ["X","Y"] */
export function splitList(s) {
  return s.split(/(?:^|[\s,;]+)\(?[a-z]\)\s+|;\s*/i).map(clean).filter((x) => x.length > 1)
}

/** "Name (alias a) X b) Y). Address: ..." → { name, aliases } */
// A "." or ":" after one of these does not end a name: an abbreviation, an initial, or an alias label.
const NOT_END = /(?:^|\s)(?:Co|Ltd|Inc|Corp|Dr|St|Mr|Ms|Prof|Eng|S\.?A|N\.?V|B\.?V|Gen|Col|\p{Lu}|[afn]\.k\.a\.?|alias(?:es)?)$/iu
export function splitHead(head) {
  let h = head.replace(/^NAME:\s*/i, "").trim()
  const s = h.match(STOP)
  if (s) h = h.slice(0, s.index)
  // 2580/2001 entities: ‘Abu Nidal Organisation’ – ‘ANO’ (a.k.a. ‘Black September’). Every quoted span is a name; an ’ before a letter is an apostrophe.
  if (h.startsWith("‘")) {
    const quoted = [...h.matchAll(/‘((?:[^‘’]|’(?!\s*(?:$|[–—\-,;.)(‘]|including\b)))+)’/gu)].map((m) => m[1].trim()).filter(Boolean)
    if (quoted.length) return { name: quoted[0], aliases: [...new Set(quoted.slice(1).flatMap(explodeName))] }
  }
  // 267/2012 annex VIII: "Shahid Satarri Industries. Shahid Sattari Industries is owned … A.K.A.: Shahid Sattari Group Equipment Industries." — the label sits behind the description that is cut below.
  const labelled = [...h.matchAll(/\b[afn]\.k\.a\.?\s*:\s*(.+?)(?=\.\s+[A-Z]|$)/gi)].flatMap((m) => explodeName(m[1]))
  h = h.replace(/\s+(?:has|is|was|are|who|which|Listed pursuant|and the following)\s.*$/i, (m) => (h.length - m.length > 3 ? "" : m))
  // "Name. Description ..." / "Name: Description ..." (267/2012 annex VIII): keep the name only. Abbreviations ("Co.", "S.A.") do not end a name.
  if (h.length > 60) {
    let depth = 0
    for (let i = 0; i < h.length; i++) {
      const c = h[i]
      if (c === "(") depth++
      else if (c === ")") depth = Math.max(0, depth - 1)
      else if (depth === 0 && i >= 6 && ((c === "." && /^\.\s+[A-Z]/.test(h.slice(i, i + 3))) || (c === ":" && h[i + 1] === " "))) {
        const before = h.slice(0, i)
        if (NOT_END.test(before)) continue // an abbreviation or an alias label, not the end of the name
        h = before
        break
      }
    }
  }
  // 267/2012 annex VIII print the name twice: "Sepanir: Sepanir is owned …", "Tiz Pars. Tiz Pars is a cover name …", "Rahab Engineering Institute: Rahab is …".
  const alnum = (x) => x.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
  const depthAt = (n) => [...h.slice(0, n)].reduce((d, c) => (c === "(" ? d + 1 : c === ")" ? Math.max(0, d - 1) : d), 0)
  for (const m of h.matchAll(/[.:]\s+/g)) {
    const [before, after] = [h.slice(0, m.index), h.slice(m.index + m[0].length)]
    if (depthAt(m.index) > 0 || NOT_END.test(before)) continue
    const [a, b] = [alnum(before), alnum(after)]
    if (a.length >= 3 && (b.startsWith(a.slice(0, 6)) || (b.length >= 4 && a.startsWith(b)))) {
      h = before
      break
    }
  }
  const [name, ...aliases] = [...new Set([...explodeName(h), ...labelled])]
  return { name: name ?? "", aliases }
}

/** "A. Natural persons" / "Legal persons, entities and bodies" → "P" | "E" | "" (unknown). */
export function sectionOf(heading) {
  const h = (heading ?? "").toLowerCase()
  if (/natural and legal|legal and natural/.test(h)) return ""
  if (/natural|individual/.test(h)) return "P"
  if (/legal|entit|bod(?:y|ies)|group|undertaking|organi[sz]ation|compan/.test(h)) return "E"
  if (/person/.test(h)) return "P"
  return ""
}

function annexTitle(items) {
  const i = items.findIndex((x) => x.k === "p" && /^ANNEX\b/i.test(x.text))
  for (const x of items.slice(i + 1, i + 5)) if (x.k === "p" && x.text) return x.text
  return ""
}

/** One numbered entry quoted in an act's text: "NAME (alias: a) X b) Y) Designation: ... DOB: ..." → the entry shape. */
export function textEntry({ regime, annex, no, text, section }) {
  const { name, aliases } = splitHead(text)
  const dob = text.match(DOB) ? [text.match(DOB)[1].trim()] : []
  return { regime, annex, table: 0, section, no, names: [...new Set([name, ...aliases].map(clean).filter(Boolean))], dob, listedOn: "", lineage: null }
}

/** Header inventory hook (corpus/headers.mjs, N7): called once per table that reaches tableEntries, with the header cells and which of them are read as names. No effect when `fn` is null. */
export const tableProbe = { fn: null }
export const columnKind = (h) => (NAME_COL.test(h) ? "name" : INFO_COL.test(h) ? "info" : DATE_COL.test(h) ? "date" : h.trim() ? "other" : "blank")

export function tableEntries(it, ctx, out, heading = "") {
  // An amendment marker around a header cell ("►M2 Names ◄", 2020/1998 Annex I, original-script names) is not part of the heading.
  const head = (c) => c.text.replace(MARKS, " ").replace(/\s+/g, " ").trim()
  const hdrAt = it.rows.findIndex((r) => !r.mark && r.some((c) => NAME_COL.test(head(c))) && !r.some((c) => /^cn\b|combined nomenclature|\bgood\b|description/i.test(head(c))))
  if (hdrAt < 0 || hdrAt > 3) {
    tableProbe.fn?.({ regime: ctx.regime, annex: ctx.annex, found: false, hdr: (it.rows.find((r) => !r.mark) ?? []).map(head), nameCols: [] })
    return false
  }
  const hdr = it.rows[hdrAt].map(head)
  const nameCols = hdr.flatMap((h, i) => (NAME_COL.test(h) ? [i] : []))
  tableProbe.fn?.({ regime: ctx.regime, annex: ctx.annex, found: true, hdr, nameCols, rows: it.rows.slice(hdrAt + 1) })
  const iInfo = hdr.findIndex((h) => INFO_COL.test(h))
  const iDate = hdr.findIndex((h) => DATE_COL.test(h))
  const numCol = nameCols[0] > 0 && !hdr[0].trim() ? 0 : -1
  ctx.table++
  const section = sectionOf(heading) || (ctx.table === 1 ? "P" : ctx.table === 2 ? "E" : "")
  const seen = new Map()
  let parent = ""
  for (const r of it.rows.slice(hdrAt + 1)) {
    if (r.mark) {
      ctx.lineage = r.mark
      continue
    }
    if (r.length === 1 && !NAME_COL.test(hdr[0] ?? "")) continue
    const noText = r[0]?.text ?? ""
    let num = numCol === 0 ? numberOf(noText, parent) : null
    // Sub-entries whose letter sits next to the name: "(a) Isfahan Optics" in the number cell, or an empty number cell and "(a) Arfa Paint" in the name cell.
    let lead = null
    if (numCol === 0 && !num && parent) {
      lead = noText.match(/^\(([a-z])\)\s+(\S.*)$/is)
      const firstPara = nameCols.map((i) => r[i]?.paras?.[0] ?? "").find(Boolean) ?? ""
      const inName = !noText.trim() && firstPara.match(/^\(([a-z])\)\s+\S/i)
      if (lead) num = { no: `${parent}.${lead[1]}`, parent }
      else if (inName) num = { no: `${parent}.${inName[1]}`, parent }
    }
    if (numCol === 0 && !num) continue
    if (num) parent = num.parent
    const paras = nameCols.flatMap((i) => (r[i]?.paras ?? []).map((p) => p.replace(/^\(([a-z])\)\s+(?=\S)/i, "")))
    // A name broken over two paragraphs ("Alba Luz RAMOS" / "VANEGAS", "Xavier Antonio" / "MORENO REYES"): the joined form is a name too.
    const joined = nameCols.flatMap((i) => {
      // Amendment markers and a footnote marker "(*1)" after the surname (2020/1998) are not part of the name and must not block the join.
      const ps = (r[i]?.paras ?? []).map((p) => p.replace(/^\(([a-z])\)\s+(?=\S)/i, "").replace(MARKS, " ").replace(/\s*\(\*\s*\d*\)\s*$/, "").replace(/\s+/g, " ").trim())
      // Surname of up to 3 words only when it is printed in Latin capitals ("HERNÁNDEZ DE HERNÁNDEZ"); otherwise 2.
      const surname = ps[1]?.split(/\s+/).length ?? 0
      const fits = surname <= 2 || (surname === 3 && ps[1] === ps[1].toUpperCase() && /^[\p{Script=Latin}\s'’-]+$/u.test(ps[1]))
      return ps.length === 2 && fits && !/[(:;,]|a\.k\.a|alias/i.test(ps.join(" ")) ? [ps.join(" ")] : []
    })
    const names = [...new Set([...(lead ? [lead[2]] : []), ...paras, ...joined].flatMap(explodeName))]
    if (!names.length) continue
    const info = iInfo >= 0 ? r[iInfo]?.paras ?? [] : []
    // Appended after the numbering source (names[0]), so entry ids do not move.
    const infoNames = info.flatMap((p0, i) => {
      // "Alias:" alone in a paragraph, the list in the next one (2019/796 Emennet Pasargad).
      const p = INFO_LABEL_ONLY.test(p0) ? `${p0} ${info[i + 1] ?? ""}` : p0
      const m = p.match(INFO_ALIAS)
      if (!m) return []
      const cut = m[1].search(INFO_STOP)
      const list = cut >= 0 ? m[1].slice(0, cut) : m[1]
      const quoted = [...list.matchAll(/[‘“]([^’”]{2,80})[’”]/g)].map((q) => q[1].trim()) // ‘A’, ‘B’: every quoted span is a name
      return quoted.length ? quoted.flatMap(explodeName) : explodeName(list)
    })
    out.push({
      regime: ctx.regime,
      annex: ctx.annex,
      table: ctx.table,
      section,
      no: num ? num.no : nameId(names[0], seen),
      names: infoNames.length ? [...new Set([...names, ...infoNames])] : names,
      dob: info.flatMap((p) => (p.match(DOB) ? [p.match(DOB)[1].trim()] : [])),
      listedOn: iDate >= 0 ? r[iDate]?.text ?? "" : "",
      lineage: ctx.lineage,
    })
  }
  return true
}

export function flowEntries(items, ctx, out) {
  let cur = null
  const seen = new Map()
  const flush = () => {
    if (!cur) return
    const { name, aliases } = splitHead(cur.head)
    const names = [name, ...aliases]
    const dob = []
    for (const b of cur.body) {
      const l = b.match(LABELLED)
      if (l) names.push(...explodeName(l[2]))
      for (const q of b.matchAll(/(?:good|low) quality a\.k\.a\.:\s*(.+?)(?=\s+(?:good|low) quality|\s+nationality|\s+passport|$)/gi)) names.push(...explodeName(q[1]))
      const d = b.match(DOB)
      if (d) dob.push(d[1].trim())
    }
    const d0 = cur.head.match(DOB)
    if (d0) dob.push(d0[1].trim())
    const uniq = [...new Set(names.map(clean).filter((x) => x && !/^\(?deleted\)?$/i.test(x)))]
    if (name && uniq.length) out.push({ regime: ctx.regime, annex: ctx.annex, table: 0, section: sectionOf(cur.heading), no: cur.no ?? nameId(uniq[0], seen), names: uniq, dob, listedOn: "", lineage: cur.lineage })
    cur = null
  }
  let fresh = false // the previous item was a heading or an amendment marker: an unnumbered entry may start here
  const LABEL = /^(?:Location|Address|Date of (?:UN )?designation|Other information)\s*:/i
  // An unnumbered entry printed as one paragraph (881/2002 Annex IA, Usama bin Laden): its own text carries the data labels.
  const WHOLE = /\b(?:Date of birth|Date of designation[^:]*|Other information)\s*:/i
  for (const [at, it] of items.entries()) {
    const wasFresh = fresh
    fresh = it.k === "mark" || (it.k === "p" && /title-gr-seq-level-\d|oj-ti-grseq/.test(it.cls))
    if (it.k === "mark") {
      flush()
      ctx.lineage = it.lineage
    } else if (it.k === "p" && wasFresh && !/^ANNEX\b/i.test(it.text) && /a\.k\.a\.?|alias/i.test(it.text) && (LABEL.test(items[at + 1]?.text ?? "") || (/^natural person\b/i.test(ctx.heading ?? "") && /\bnorm\b/.test(it.cls) && !/^[A-Za-z ]{1,20}\s*:/.test(it.text) && WHOLE.test(it.text))) && !/^\(?\d{1,4}[.)]/.test(it.text)) {
      // 356/2010 "II. Entities": "Al-Shabaab (a.k.a. …) / Location: … / Other information: …" carries no number.
      flush()
      cur = { no: null, head: it.text, body: [], lineage: ctx.lineage, heading: ctx.heading }
    } else if (it.k === "list") {
      const n = it.no.match(/\(?(\d{1,4})[.)]/)
      flush()
      if (it.text && !/^\(?deleted\)?$/i.test(it.text)) {
        cur = { no: n ? n[1] : null, head: it.text, body: [], lineage: ctx.lineage, heading: ctx.heading }
        flush()
      }
    } else if (it.k === "p") {
      const n = it.text.match(/^\(?(\d{1,4})[.)]\s*(\S.*)$/)
      if (n && /title-gr-seq-level|norm|tbl/.test(it.cls)) {
        flush()
        cur = { no: n[1], head: n[2], body: [], lineage: ctx.lineage, heading: ctx.heading }
      } else if (/title-gr-seq-level-\d|oj-ti-grseq/.test(it.cls) || /^ANNEX\b/i.test(it.text)) {
        flush()
        if (!/^ANNEX\b/i.test(it.text)) ctx.heading = it.text
      }
      else if (/^(?:list of|natural|legal|persons?\b|entities|individuals|[A-Z]\.\s)/i.test(it.text) && it.text.length < 160 && !/:/.test(it.text.slice(0, 40))) {
        flush()
        ctx.heading = it.text
      } else if (cur && it.text) cur.body.push(it.text)
    } else if (it.k === "table") flush()
  }
  flush()
}

/** @returns {{entries: object[], annexes: {id:string,title:string,count:number,layout:string}[]}} */
export function parseRegime(html, { regime }) {
  const root = parseHtml(html)
  const entries = []
  const annexes = []
  const known = { person: [], other: [], emptyMarked: [], failed: [] } // every annex id in the document: a person-list annex that parsed empty must not hide an act's listing
  for (const a of findAll(root, (n) => /^anx_/.test(n.attrs.id ?? ""))) {
    const id = a.attrs.id.slice(4)
    const items = flatten(a)
    const title = annexTitle(items)
    if (NOT_PERSON.test(title) || (title && !PERSON.test(title))) {
      known.other.push(id)
      continue
    }
    known.person.push(id)
    const ctx = { regime, annex: id, table: 0, lineage: null }
    const before = entries.length
    let layout = "flow"
    const tables = items.filter((x) => x.k === "table")
    let usedTable = false
    let heading = ""
    for (const x of items) {
      if (x.k === "p" && x.text && x.text.length < 140 && !/^ANNEX\b/i.test(x.text)) heading = x.text
      else if (x.k === "table") usedTable = tableEntries(x, ctx, entries, heading) || usedTable
    }
    if (usedTable) layout = "table"
    else flowEntries(items, ctx, entries)
    if (entries.length > before) annexes.push({ id, title, count: entries.length - before, layout })
    // An annex that really prints nothing ("[…]" or a bare dash) is empty; one that merely parsed to nothing is a parse failure.
    else if (items.some((x) => (x.k === "p" || x.k === "list") && /^(?:\[\s*(?:…|\.{3})\s*\]|[—–-]+)$/.test((x.text ?? "").trim()))) known.emptyMarked.push(id)
    else known.failed.push({ id, title })
  }
  return { entries, annexes, known }
}
