// Parse one amending act (Council/Commission implementing regulation or amending regulation) from
// Cellar XHTML into annex operations the layering step can apply:
//   { op: "add"|"replace"|"delete", regime, annex, section, entries[] | numbers[] }
// Anything the parser cannot read with certainty goes to `unsupported` with the instruction text:
// build.mjs treats an unsupported act as an unparsed act (condition 5: page the founder, list ages).
import { cls, findAll, isEl, parseHtml, text } from "./html.mjs"
import { flatten, paras, tableRows } from "./items.mjs"
import { flowEntries, sectionOf, splitHead, tableEntries, textEntry } from "./parse.mjs"

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

/** "Regulation (EU) No 269/2014" / "Regulation (EU) 2024/2642" / "Regulation (EC) No 765/2006" → "2014R0269" style ids. */
export function regimeIdFromRef(ref) {
  const m = ref.match(/(\d{1,4})\/(\d{1,4})/)
  if (!m) return null
  const [a, b] = [m[1], m[2]]
  // 2024/2642 and 2024/386 are year/number; 269/2014 and 2580/2001 are number/year. A first part above next year cannot be a year.
  const [n, y] = +a >= 1900 && +a <= new Date().getFullYear() + 1 ? [b, a] : [a, b]
  return `${y}R${String(n).padStart(4, "0")}`
}

/** A two-column table of "‘47." | entry text rows (no "Names" header): entries printed in an instruction. */
const numbered = (t) => {
  const rows = tableRows(t).filter((r) => !r.mark)
  return rows.length > 0 && rows.every((r) => r.length === 2 && /^[‘'’]?\s*\d{1,4}\.?\s*$/.test(r[0].text) && r[1].paras.length)
}
/** Entry paragraphs → "NAME (alias ...) Other information: the rest": only the leading name/alias paragraphs are names. */
const ALIAS_PARA = /^\(?\s*(?:(?:good|low) quality\s+)?(?:alias|a\.k\.a|f\.k\.a|n\.k\.a|also known as|formerly known as|name \(original script\)|original script)/i
function headAndRest(ps) {
  let i = 1
  while (i < ps.length && ALIAS_PARA.test(ps[i])) i++
  const rest = ps.slice(i).join(" ")
  return ps.slice(0, i).join(" ") + (rest ? `. Other information: ${rest}` : "")
}
/** Tables that print one entry per table as "| | 1. | text |" become list items, so the flow reader takes them. */
const listified = (items) =>
  items.flatMap((it) => {
    if (it.k !== "table") return [it]
    return it.rows.flatMap((r) => {
      if (r.mark) return []
      const i = r.findIndex((c) => /^\(?\d{1,4}[.)]$/.test(c.text.trim()))
      return i >= 0 && r[i + 1] ? [{ k: "list", no: r[i].text.trim(), text: r[i + 1].text, paras: r[i + 1].paras }] : []
    })
  })
const CAS = /\bCAS(?:\s+No\.?)?\s+\d{2,7}-\d{2}-\d\b/
const isDataTable = (t) => tableRows(t).slice(0, 3).some((r) => !r.mark && r.some((c) => /^names?$/i.test(c.text)))

export function parseAct(html, { celex }) {
  const root = parseHtml(html)
  const body = findAll(root, (n) => n.tag === "body")[0] ?? root
  // Stream of text blocks and data tables in document order.
  const stream = []
  const go = (n) => {
    for (const c of n.children) {
      if (!isEl(c)) {
        // Bare text between elements ("<p>ANNEX</p>In Annex III …, the following entry is added:"): the instruction itself.
        const t = text(c)
        if (t) stream.push({ k: "text", cls: "bare", text: t })
        continue
      }
      if (c.tag === "table" && isDataTable(c)) stream.push({ k: "data", table: c })
      else if (c.tag === "table" && numbered(c)) for (const r of tableRows(c)) stream.push({ k: "text", cls: "numbered-entry", text: `‘${r[0].text.replace(/^[‘'’\s]+/, "").replace(/\.$/, "")}. ${headAndRest(r[1].paras)}’` })
      else if (c.tag === "p") {
        const t = text(c)
        if (t) stream.push({ k: "text", cls: cls(c).join(" "), text: t })
      } else go(c)
    }
  }
  go(body)
  const title = stream.filter((x) => x.k === "text" && /oj-doc-ti/.test(x.cls)).map((x) => x.text)
  const heading = title.join(" ")
  const dateM = text(body).match(/\b(\d{1,2}\.\d{1,2}\.\d{4})\b/)
  const ojDate = dateM ? dateM[1].split(".").reverse().map((x) => x.padStart(2, "0")).join("-") : null
  const force = stream.find((x) => x.k === "text" && /shall enter into force/i.test(x.text))?.text ?? ""
  // The act's own number comes first in the heading; the regulation it implements/amends comes after "implementing"/"amending".
  const targets = [...heading.replace(/^.*?\d{4}\/\d+\s/, "").matchAll(/Regulation \((?:EU|EC)\)(?: No)? \d+\/\d+/gi)].map((m) => regimeIdFromRef(m[0]))
  const at = stream.findIndex((x) => x.k === "text" && /^ANNEX(?:\s+[IVXLC]+)?$/i.test(x.text.trim()))
  const ops = []
  const unsupported = []
  const notNames = [] // numbered points that are goods, not persons: listed, never screened
  if (at < 0) {
    // "In Annex I to Regulation (EU) No 269/2014, the following entry is added …" written in an Article, with no ANNEX section.
    const body = stream.map((x) => x.text ?? "").join(" ")
    const listing = /\bAnnex(?:es)?\s+[IVXLC]+[a-z]?\b[^.]{0,240}\b(?:is|are|be)\s+(?:added|inserted|replaced|deleted|amended)\b/i.test(body)
    return { celex, heading, ojDate, force, targets, ops, unsupported: [{ reason: listing ? "annex amended in the article text, no ANNEX section" : "no ANNEX section (regulation text amended, not an annex list)" }] }
  }

  // "The list … in Annex II to Regulation (EC) No 2580/2001 is set out in the Annex": the act re-adopts the whole list.
  const before = stream.slice(0, at).map((x) => x.text ?? "").join(" ")
  const full = before.match(/\blist\b[^.]{0,240}?\bin Annex ([IVXLC]+[a-z]?) to (Regulation \((?:EU|EC)\)(?: No)? \d+\/\d+)[^.]{0,120}?\bis set out in the Annex/i)
  if (full) {
    const regime = regimeIdFromRef(full[2])
    const container = findAll(root, (n) => /^anx_/.test(n.attrs.id ?? ""))[0]
    const items = container ? listified(flatten(container)) : []
    const entries = []
    flowEntries(items, { regime, annex: full[1], table: 0, lineage: null, heading: "" }, entries)
    if (!entries.length) return { celex, heading, ojDate, force, targets, ops, unsupported: [{ reason: "full list re-adopted but no entries could be read", annex: full[1] }] }
    return { celex, heading, ojDate, force, targets, ops: [{ op: "replaceAll", regime, annex: full[1], section: "", entries }], unsupported }
  }

  let main = "" // the instruction sentence: "... are added / replaced / deleted ..."
  let heads = [] // short headings since the previous data table ("Persons", "Entities")
  let regimeRef = null
  let annex = null
  const deleteBlocks = []
  let namedCtx = null // annex, regulation and instruction in force when the first name was read
  const deleteNamed = [] // "(1) ‘NAME (alias …). Date of birth …’" quoted in full under a deletion instruction, no entry number
  let pendingDel = null // a sentence that says something is deleted, until numbers, quoted entries or a table take it over
  const settleDel = () => {
    if (pendingDel) unsupported.push({ reason: "deletion sentence not recognised", annex, text: pendingDel.slice(0, 300) })
    pendingDel = null
  }
  const lastAnnex = () => annex
  let unconsumed = false // an instruction verb was seen that no operation has taken over
  // "(1) ‘OLD entry’ / is replaced by the following: / ‘NEW entry’" (881/2002 identifying-data amendments, entries unnumbered):
  // the old entry is matched by its primary name, the new one replaces it whole. A pair is only taken when all three parts are read.
  let lastQuoted = null // the last quoted entry text seen under an open instruction, until "is replaced by the following" claims it
  let replaceOld = null // that old entry, once "is replaced by the following:" was read; the next quoted entry is its replacement
  let pairInstr = false // an "identifying data … is amended as follows" instruction was read: it must end in at least one read pair
  const closed = (t) => /[’']\s*;?\s*$/.test(t.trim()) // a quoted entry ends with its closing quote inside the same paragraph
  // The qualifiers 881/2002 amendments hang on aliases ("(a) X, born 5.2.1969 in Tripoli, Libya, (b) Y", "Z (formerly listed as)") are not part of a name.
  const tidy = (t) => t.replace(/\s*\(formerly listed as\)/gi, "").replace(/,?\s+born\s+[\d.]+\s+in\s+[^;()]*?(?=,\s*\(?[a-z]\)|;|\)|\.\s|$)/gi, "")
  const unquote = (t) => t.replace(/^(?:\(\d{1,4}\))?\s*[‘']\s*/, "").replace(/[’']\s*;?\s*$/, "").trim()
  let narr = [] // numbered entries quoted in the instruction text itself ("‘45. NAME (alias: ...) DOB: ...’"), no table
  const headingOf = (t) => t.match(/(?:under (?:the )?heading|in (?:the )?section|under section|to section)[^‘’]{0,12}‘([^’]+)’/i)?.[1]
  const addNarr = (t) => {
    for (const chunk of t.split(/[‘']\s*(?=\d{1,4}\.\s+\p{Lu})/u).slice(1)) {
      const m = chunk.replace(/[’'][^’']*$/, "").match(/^(\d{1,4})\.\s+(.+)$/s)
      if (m) narr.push({ no: m[1], text: m[2], annex, regimeRef })
    }
  }
  const flushNarr = () => {
    const kind = /replaced/i.test(main) ? "replace" : /added|inserted/i.test(main) ? "add" : null
    // The annex and regulation in force when each entry was read (a later "Annex Ia ..." line must not take them over).
    const { annex: nAnnex, regimeRef: nRef } = narr[0] ?? {}
    const regime = nRef ? regimeIdFromRef(nRef) : targets[0]
    // A goods list printed as numbered points (765/2006 Annex Va, 2026/2845: "1. Ethylenediaminetetraacetic acid (EDTA) (CAS 60-00-4)")
    // is not a list of names. Only when EVERY point carries a CAS number: a mixed batch stays an op (extra hits, never a lost name).
    if (narr.length && narr.every((n) => CAS.test(n.text))) {
      notNames.push({ reason: "goods list (every point has a CAS number)", regime, annex: nAnnex, points: narr.map((n) => n.no) })
      narr = []
      unconsumed = false // the instruction was read: it replaces a goods list
      return
    }
    if (narr.length && kind && regime && nAnnex) {
      const section = sectionOf(headingOf(main) ?? "")
      const entries = narr.map((n) => textEntry({ regime, annex: nAnnex, no: n.no, text: n.text, section }))
      ops.push({ op: kind, regime, annex: nAnnex, section, entries })
      unconsumed = false
    } else if (narr.length) unsupported.push({ reason: "quoted entries without a recognised add/replace instruction", annex: nAnnex, text: narr[0].text.slice(0, 300) })
    narr = []
  }
  const flushDelete = () => {
    if (deleteNamed.length && namedCtx) {
      const { annex: nAnnex, regimeRef: nRef, main: nMain } = namedCtx
      const regime = nRef ? regimeIdFromRef(nRef) : targets[0]
      if (regime && nAnnex) {
        ops.push({ op: "deleteNamed", regime, annex: nAnnex, section: sectionOf(headingOf(nMain) ?? ""), names: deleteNamed.splice(0) })
        pendingDel = null
        unconsumed = false
      }
      deleteNamed.length = 0
      namedCtx = null
    }
    if (!/deleted|removed/i.test(main) || !deleteBlocks.length) return
    const numbers = [...new Set(deleteBlocks.flatMap((t) => [...deletedNumbers(t), ...[...t.matchAll(/(?:^|[;\s])[‘']?(\d{1,4})\.\s/g)].map((m) => m[1])]))]
    const regime = regimeRef ? regimeIdFromRef(regimeRef) : targets[0]
    if (numbers.length && regime && annex) unconsumed = false
    // "5. Political Security Directorate; 6. General ..." names, when the act prints them next to the numbers.
    const labels = {}
    for (const t of deleteBlocks) for (const m of t.matchAll(/(?:^|[;\s])[‘']?(\d{1,4})\.\s+([^;‘’]{3,120}?)\s*(?=;|$|\.\s*$|[’'])/g)) labels[m[1]] ??= m[2].trim()
    if (numbers.length && regime && annex) ops.push({ op: "delete", regime, annex, section: sectionOf(main.match(/‘([^’]+)’/)?.[1] ?? ""), numbers, labels })
    else unsupported.push({ reason: "deletion without readable entry numbers", annex, text: main.slice(0, 300) })
    deleteBlocks.length = 0
    main = ""
  }
  for (const x of stream.slice(at + 1)) {
    if (x.k === "text") {
      if (/^(ELI|ISSN)\b/.test(x.text)) continue
      const prior = unconsumed
      // "The identifying data for the following entries … is amended as follows:" is consumed by the pairs below, which are checked one by one (a pair that is not fully read goes to `unsupported` at once).
      const isPairInstr = x.text.length >= 40 && /^(?:\(\d+\)\s)?The identifying data for the following entr(?:y|ies)\b.*\b(?:is|are) amended as follows:?\s*$/i.test(x.text.trim())
      if (isPairInstr) pairInstr = true
      else if (/\b(?:added|inserted|replaced|deleted|removed|amended)\b/i.test(x.text)) unconsumed = true
      const quotedEntry = main && /^(?:[‘']\s*\d{1,4}\.|(?:\(\d{1,4}\))?\s*[‘'])\s*\p{Lu}/u.test(x.text) // an entry quoted under an open instruction: its reasons may say "removed" or "replaced", "Annex X" or "Regulation (EU) …"
      if (replaceOld) {
        // The replacement must be the very next quoted paragraph and close its own quote; anything else is unsupported, never skipped.
        const { old: pending, prior: before } = replaceOld
        replaceOld = null
        const regime = regimeRef ? regimeIdFromRef(regimeRef) : targets[0]
        const oldName = quotedEntry && closed(x.text) ? splitHead(unquote(pending)).name : ""
        if (quotedEntry && closed(x.text) && regime && annex && oldName) {
          const section = sectionOf(headingOf(main) ?? "")
          const raw = unquote(x.text)
          ops.push({ op: "replaceNamed", regime, annex, section, oldName, entry: textEntry({ regime, annex, no: "", text: tidy(raw), section }), text: raw })
          unconsumed = before // the pair leaves the flag exactly as it was before its old entry: it never clears an earlier unread instruction
        } else unsupported.push({ reason: "replacement entry not read after 'is replaced by the following'", annex, text: pending.slice(0, 200) })
        continue
      }
      if (quotedEntry && !/^is replaced by the following/i.test(x.text)) lastQuoted = { text: x.text, prior }
      if (lastQuoted && /^is replaced by the following:?$/i.test(x.text.trim())) {
        const { text: old, prior: before } = lastQuoted
        lastQuoted = null
        // The old entry was also taken as a quoted deletion or a numbered entry when the instruction in force deletes or numbers: refuse rather than delete a replaced person.
        if (/\b(?:deleted|removed|added|inserted)\b/i.test(main) || narr.length || deleteNamed.length || !closed(old)) unsupported.push({ reason: "pair under an instruction that also deletes/adds, or old entry not closed", annex, text: old.slice(0, 200) })
        else replaceOld = { old, prior: before }
        if (!replaceOld) unconsumed = true
        else unconsumed = before
        continue
      }
      if (!quotedEntry && /^is replaced by the following/i.test(x.text.trim())) unsupported.push({ reason: "'is replaced by the following' without a quoted old entry", annex, text: x.text.slice(0, 200) })
      const r = quotedEntry ? null : x.text.match(/Regulation \((?:EU|EC)\)(?: No)? \d+\/\d+/)
      if (r) regimeRef = r[0]
      const a = quotedEntry ? null : x.text.match(/\bAnnex(?:es)? ([IVXLC]+[a-z]?)\b/)
      if (a) annex = a[1]
      if (!quotedEntry && (x.text.length >= 60 || (x.text.length >= 30 && /^(?:\(\d+\)\s)?the (?:following|entr)/i.test(x.text)) || /entr(?:y|ies)\s+[\d, and]+\s+(?:is|are)\s+deleted/i.test(x.text)) && /added|inserted|replaced|deleted|removed|amended/i.test(x.text)) {
        flushDelete()
        flushNarr()
        settleDel()
        if (/\b(?:is|are|be)\s+(?:deleted|removed)\b/i.test(x.text)) pendingDel = x.text
        main = /amended as follows/i.test(x.text) && main && !isPairInstr ? main : x.text
        heads = []
        lastQuoted = null
        if (/[‘']\s*\d{1,4}\.\s+\p{Lu}/u.test(x.text)) addNarr(x.text)
        if (/entr(?:y|ies) (?:number )?[\d, and]+ (?:is|are) (?:deleted|replaced)/i.test(x.text) && /deleted/.test(x.text)) (deleteBlocks.push(x.text), (pendingDel = null))
      } else if (/deleted|removed/i.test(main) && /^(?:\(\d{1,4}\))?\s*[‘']\s*\p{Lu}/u.test(x.text)) {
        const name = splitHead(x.text.replace(/^(?:\(\d{1,4}\))?\s*[‘']\s*/, "")).name
        // "… are deleted and the entry for Y is replaced by: ‘Y …’": the quoted entry may be the replacement, not a deletion.
        if (/replaced|added|inserted/i.test(main)) unsupported.push({ reason: "unnumbered quoted entries under an instruction that both deletes and replaces/adds", annex, text: x.text.slice(0, 200) })
        else if (name) (deleteNamed.push(name), (namedCtx ??= { annex, regimeRef, main }))
      } else if (/deleted|removed/i.test(main) && /^[‘']?\d{1,4}\.\s/.test(x.text)) (deleteBlocks.push(x.text), (pendingDel = null))
      else if (/^[‘']\s*\d{1,4}\.\s+\p{Lu}/u.test(x.text) && /added|inserted|replaced/i.test(main)) addNarr(x.text)
      else {
        // A short sentence that deletes something but was not taken as an instruction must never vanish: the act is held back.
        if (/\b(?:is|are|be)\s+(?:deleted|removed)\b/i.test(x.text)) unsupported.push({ reason: "deletion sentence not recognised", annex, text: x.text.slice(0, 300) })
        heads.push(x.text)
      }
      continue
    }
    flushDelete()
    flushNarr()
    const regime = regimeRef ? regimeIdFromRef(regimeRef) : targets[0]
    const kind = /replaced/i.test(main) ? "replace" : /deleted|removed/i.test(main) ? "delete" : /added|inserted/i.test(main) ? "add" : null
    const quoted = headingOf(main)
    const headText = heads.at(-1) ?? quoted ?? ""
    const section = sectionOf(heads.length ? headText : quoted ?? "")
    if (!kind || !regime || !annex) {
      unsupported.push({ reason: "instruction not recognised", annex, text: main.slice(0, 300) })
      continue
    }
    const entries = []
    tableEntries({ rows: tableRows(x.table) }, { regime, annex, table: 0, lineage: null }, entries, headText)
    if (!entries.length) unsupported.push({ reason: "data table without parsable entries", annex, text: main.slice(0, 300) })
    else {
      ops.push({ op: kind, regime, annex, section, entries: entries.map((e) => ({ ...e, section })) })
      if (kind === "delete") pendingDel = null
      unconsumed = false
    }
    heads = []
  }
  flushDelete()
  flushNarr()
  settleDel()
  if (replaceOld) unsupported.push({ reason: "'is replaced by the following' at the end of the act, no replacement entry", annex, text: replaceOld.old.slice(0, 200) })
  if (pairInstr && !ops.some((o) => o.op === "replaceNamed")) unsupported.push({ reason: "identifying-data amendment without a readable replaced entry", annex, text: main.slice(0, 300) })
  if (unconsumed) unsupported.push({ reason: "instruction text without a data table or readable deletion", annex, text: main.slice(0, 300) })
  // Text-only deletions: "entries 4 and 5 are deleted" / quoted "‘125. NAME’" blocks.
  if (!ops.some((o) => o.op === "delete") && !unsupported.length) {
    // handled below by the caller via deletedNumbers(); kept simple on purpose
  }
  if (!ops.length && !unsupported.length && !notNames.length) unsupported.push({ reason: "ANNEX section without a recognised operation", annex, text: stream.slice(at + 1, at + 4).map((x) => x.text ?? "[table]").join(" ").slice(0, 300) })
  return { celex, heading, ojDate, force, targets, ops, unsupported, notNames }
}

/** Numbers named in a text-only deletion instruction. Returns [] when the text does not clearly list entry numbers. */
export function deletedNumbers(instruction) {
  const m = instruction.match(/entr(?:y|ies)(?: number| no\.?)?s?\s+([\d,\s]+(?:and\s+\d+)?)\s+(?:is|are) deleted/i)
  if (!m) return []
  return [...m[1].matchAll(/\d+/g)].map((x) => x[0])
}

export { MONTHS }
