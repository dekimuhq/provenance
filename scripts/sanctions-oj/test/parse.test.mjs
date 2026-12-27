import assert from "node:assert/strict"
import test from "node:test"
import { parseHtml, text } from "../html.mjs"
import { explodeName, nameId, parseRegime, splitHead } from "../parse.mjs"
import { parseAct } from "../act.mjs"
import { expandNames } from "../variants.mjs"
import { actNewer, applyAct, entriesOf, stateFrom } from "../layer.mjs"

const cell = (...ps) => `<td>${ps.map((p) => `<p class="tbl-norm">${p}</p>`).join("")}</td>`
const row = (no, name, info = "DOB: 1.1.1970", date = "1.1.2026") => `<tr>${cell(no)}${cell(...[].concat(name))}${cell(info)}${cell("reason")}${cell(date)}</tr>`
const head = `<tr>${cell("")}${cell("Name")}${cell("Identifying information")}${cell("Reasons")}${cell("Date of listing")}</tr>`
const mark = (m, celex) => `<tr><td colspan="5"><p class="modref"><a href="http://publications.europa.eu/resource/celex/${celex}" title="x">${m}</a></p></td></tr>`
const annex = (inner) => `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-annex-2">List of natural and legal persons, entities and bodies</p>
<p class="title-gr-seq-level-1">A. Natural persons</p><table>${head}${inner.persons}</table>
<p class="title-gr-seq-level-1">B. Legal persons, entities and bodies</p><table>${head}${inner.entities}</table></div></body></html>`

test("tree parser survives void tags, entities and stray close tags", () => {
  const t = parseHtml("<div><p>a&amp;b<br/>c</p></span><p>d</p></div>")
  assert.equal(text(t), "a&b c d")
})

test("names: aliases, script tags and numbered parts become separate names", () => {
  assert.deepEqual(explodeName("Ivan PETROV (a.k.a. Vanya PETROV; Ivan PETROFF)"), ["Ivan PETROV", "Vanya PETROV", "Ivan PETROFF"])
  assert.deepEqual(explodeName("Aleksandr IVANOV (Russian: Александр ИВАНОВ)"), ["Aleksandr IVANOV", "Александр ИВАНОВ"])
  assert.deepEqual(explodeName("1: ABU 2: ZAYD 3: UMAR"), ["ABU ZAYD UMAR"])
  assert.equal(splitHead("Al Rashid Trust (alias (a) Al-Rasheed Trust, (b) Al Rasheed Trust). Address: Pakistan.").aliases.length, 2)
})

test("names: a bare label ('Korean name:') is not a name", () => {
  assert.deepEqual(explodeName("Korean name:"), [])
})

test("table layout: a separate Alias column (2017/1509 Annex XV) is read as names, without an a.k.a. label", () => {
  const h = `<tr>${cell("")}${cell("Name (and possible aliases)")}${cell("Alias")}${cell("Identifying information")}${cell("Date of designation")}${cell("Reasons")}</tr>`
  const r = (no, name, alias) => `<tr>${cell(no)}${cell(name)}${cell(...[].concat(alias))}${cell("DOB: 1.1.1970")}${cell("31.5.2024")}${cell("reason")}</tr>`
  const html = `<html><body><div id="anx_XV"><p class="title-annex-1">ANNEX XV</p><p class="title-annex-2">List of persons, entities and bodies referred to in Article 34</p>
<p class="title-gr-seq-level-1">A. Natural persons</p><table>${h}${r("38.", "KIM Chol Sok", "Sok Kha; Lee Un-Kang; Steven Lee")}${r("39.", "RIM Yong Hyok", "Abu Rim")}${r("40.", "NOBODY ZED", "")}</table></div></body></html>`
  const { entries } = parseRegime(html, { regime: "2017R1509" })
  assert.deepEqual(entries.map((e) => e.no), ["38", "39", "40"])
  assert.deepEqual(entries[0].names, ["KIM Chol Sok", "Sok Kha", "Lee Un-Kang", "Steven Lee"])
  assert.deepEqual(entries[1].names, ["RIM Yong Hyok", "Abu Rim"])
  assert.deepEqual(entries[2].names, ["NOBODY ZED"])
})

test("table layout: an amendment marker inside a header cell does not hide a names column (2020/1998 Annex I '►M2 Names ◄')", () => {
  const h = `<tr>${cell("")}${cell("►M2 Names (Transliteration into Latin script) ◄")}${cell("►M2 Names ◄")}${cell("Identifying information")}${cell("Reasons for listing")}${cell("Date of listing")}</tr>`
  const r = (no, latin, script) => `<tr>${cell(no)}${cell(latin)}${cell(script)}${cell("DOB: 1.1.1970")}${cell("reason")}${cell("2.3.2021")}</tr>`
  const html = `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-annex-2">List of persons, entities and bodies referred to in Article 2</p>
<p class="title-gr-seq-level-1">A. Natural persons</p><table>${h}${r("1.", "WANG Junzheng", "王君正")}</table></div></body></html>`
  const { entries } = parseRegime(html, { regime: "2020R1998" })
  assert.deepEqual(entries[0].names, ["WANG Junzheng", "王君正"])
})

test("table layout: persons and entities restart numbering, sections kept apart, lineage from markers", () => {
  const html = annex({
    persons: mark("▼M1", "32024R0001") + row("1.", ["Ana PEREZ", "a.k.a. Anita PEREZ"]) + row("2.", "Bob ROE"),
    entities: row("1.", "ACME LTD") + row("2.", "BETA GMBH"),
  })
  const { entries } = parseRegime(html, { regime: "2099R0001" })
  assert.equal(entries.length, 4)
  assert.deepEqual(entries.map((e) => e.section + e.no), ["P1", "P2", "E1", "E2"])
  assert.deepEqual(entries[0].names, ["Ana PEREZ", "Anita PEREZ"])
  assert.equal(entries[0].lineage.celex, "32024R0001")
})

test("goods tables in a persons-looking annex are not read as entries", () => {
  const html = `<div id="anx_II"><p class="title-annex-1">ANNEX II</p><p class="title-annex-2">List of goods</p><table><tr><td><p>CN code</p></td><td><p>Name of the good</p></td></tr></table></div>`
  assert.equal(parseRegime(html, { regime: "x" }).entries.length, 0)
})

const act = (instr, table) => `<html><body><p class="oj-doc-ti">COUNCIL IMPLEMENTING REGULATION (EU) 2099/9</p><p class="oj-doc-ti">of 1 January 2099</p><p class="oj-doc-ti">implementing Regulation (EU) No 1/2099 concerning restrictive measures</p>
<p class="oj-doc-ti">ANNEX</p><p class="oj-normal">${instr}</p><p class="oj-ti-grseq-1">Persons</p><table>${table}</table></body></html>`

test("act: add, replace and delete are recognised; unknown wording is unsupported, never silently skipped", () => {
  const body = head + row("3.", "Cy NEW")
  const add = parseAct(act("The following persons are added to the list set out in Annex I to Regulation (EU) No 1/2099:", body), { celex: "32099R0009" })
  assert.equal(add.ops[0].op, "add")
  assert.equal(add.ops[0].regime, "2099R0001")
  const odd = parseAct(act("Annex I is hereby reshuffled in the following manner for reasons:", body), { celex: "32099R0009" })
  assert.equal(odd.ops.length, 0)
  assert.ok(odd.unsupported.length)
})

test("act: a short deletion sentence next to a recognised add is held back, never dropped", () => {
  const pp = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
  const html = (del) => `<html><body>${pp("COUNCIL IMPLEMENTING REGULATION (EU) 2099/9 of 2 January 2099 implementing Regulation (EU) No 1/2099", "oj-doc-ti")}<div>${pp("ANNEX", "oj-doc-ti")}${pp("Annex I to Regulation (EU) No 1/2099 is amended as follows:")}<table><tr><td>${pp("(1)")}</td><td>${pp("the following entries are added under the heading ‘A. Persons’:")}<table><tr><td>${pp("‘101.")}</td><td>${pp("Extra ADDED")}${pp("Designation: Colonel DOB: 1975.")}</td></tr></table></td></tr></table><table><tr><td>${pp("(2)")}</td><td>${pp(del)}</td></tr></table></div></body></html>`
  assert.equal(parseAct(html("the entry for Mr Smith is deleted;"), { celex: "32099R0009" }).unsupported.length, 1)
  assert.deepEqual(parseAct(html("entry 3 is deleted;"), { celex: "32099R0009" }).ops.find((o) => o.op === "delete").numbers, ["3"])
  const two = parseAct(html("in the section ‘A. Persons’, entries 3 and 4 are deleted;"), { celex: "32099R0009" })
  assert.deepEqual([two.unsupported.length, two.ops.find((o) => o.op === "delete").numbers], [0, ["3", "4"]])
})

test("layer: add, replace (accounted), delete, idempotent re-apply, conflicts leave state untouched", () => {
  const base = parseRegime(annex({ persons: row("1.", "Ana PEREZ") + row("2.", "Bob ROE"), entities: row("1.", "ACME LTD") }), { regime: "2099R0001" }).entries
  const state = stateFrom(base)
  const mk = (op, entries, extra = {}) => ({ celex: "32099R0009", ojDate: "2099-01-01", ops: [{ op, regime: "2099R0001", annex: "I", section: "P", entries, ...extra }] })
  const e = (no, ...names) => ({ regime: "2099R0001", annex: "I", section: "P", no, names, table: 1 })
  assert.deepEqual(applyAct(state, mk("add", [e("3", "Cy NEW")])).added, 1)
  assert.equal(applyAct(state, mk("add", [e("3", "Cy NEW")])).already, 1) // idempotent
  assert.equal(applyAct(state, mk("replace", [e("2", "Bob ROE-SMITH")])).replaced, 1)
  const before = entriesOf(state).length
  const bad = applyAct(state, mk("replace", [e("9", "Nobody")]))
  assert.ok(bad.conflicts.length && entriesOf(state).length === before) // all-or-nothing
  assert.equal(applyAct(state, mk("add", [e("1", "Someone ELSE")])).conflicts.length, 1) // slot taken by a different entry
  assert.equal(applyAct(state, { celex: "x", ops: [{ op: "delete", regime: "2099R0001", annex: "I", section: "P", numbers: ["1"] }] }).deleted, 1)
})

test("sub-entry numbers, marker noise and footnotes in the number cell", () => {
  const html = annex({
    persons:
      row("5.", "Bank ONE") + row("5. (a)", "Branch A") + row("(b)", "Branch B") + row("7a. (1)", "Sub SEVEN") + row("26.a.", "Dot LETTER") +
      row("►M27 3. ◄", "Marked THREE") + row("118 (*1) .", "Footnoted").replace("</tr>", "</tr>"),
    entities: row("1.", "ACME LTD"),
  })
  const { entries } = parseRegime(html, { regime: "2099R0001" })
  assert.deepEqual(entries.filter((e) => e.section === "P").map((e) => e.no), ["5", "5.a", "5.b", "7a.1", "26.a", "3", "118"])
})

test("bare list rows (no grid) are entries; a list wrapping paragraphs is descended into", () => {
  const html = `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-gr-seq-level-1">List of persons, groups and entities</p>
<p class="title-gr-seq-level-2">Natural persons</p>
<p class="modref"><a href="http://publications.europa.eu/resource/celex/32016R0013" title="x">▼M242</a></p>
<div class="list">Nashwan ABD (alias (a) Abu One, (b) Abu Two). Date of birth: 1961.</div>
<div class="grid-container grid-list"><div class="list grid-list-column-1"><span>— </span></div><div class="grid-list-column-2"><div class="list">Second PERSON. Nationality: X.</div></div></div>
<div class="list"><p class="norm">(1) Third PERSON. Date of birth: 1970.</p></div></div></body></html>`
  const { entries } = parseRegime(html, { regime: "2099R0002" })
  assert.deepEqual(entries.map((e) => e.names[0]), ["Nashwan ABD", "Second PERSON", "Third PERSON"])
  assert.deepEqual(entries[0].names, ["Nashwan ABD", "Abu One", "Abu Two"])
  // Unnumbered entries are keyed by their primary name, not by position: re-numbering between consolidations must not move them.
  assert.deepEqual(entries.map((e) => e.no), ["n:nashwan-abd", "n:second-person", "1"])
  const reordered = html.replace(/<div class="list">Nashwan[^]*?<\/div>\n/, "")
  assert.equal(parseRegime(reordered, { regime: "2099R0002" }).entries[0].no, "n:second-person")
})

test("name ids: repeat in one annex gets #2, diacritics and case fold, non-Latin kept", async () => {
  const { nameId } = await import("../parse.mjs")
  const seen = new Map()
  assert.deepEqual(["José  O'Neil", "JOSE O NEIL", "عصام"].map((n) => nameId(n, seen)), ["n:jose-o-neil", "n:jose-o-neil#2", "n:عصام"])
})

test("unnumbered entity entry: '(a.k.a. a) X, b) Y)' is an alias list, not an infix alias", () => {
  const out = explodeName("Al-Shabaab (a.k.a. a) Al-Shabab, b) Shabaab, c) The Youth)")
  assert.deepEqual(out, ["Al-Shabaab", "Al-Shabab", "Shabaab", "The Youth"])
  const html = `<html><body><div id="anx_I"><p class="title-annex-1">ANNEX I</p><p class="title-gr-seq-level-1">List of persons and entities</p>
<p class="title-gr-seq-level-2">II. Entities</p><p class="modref"><a href="http://publications.europa.eu/resource/celex/32012R0001" title="x">▼M9</a></p>
<p class="norm">Al-Shabaab (a.k.a. a) Al-Shabab, b) Shabaab)</p><p class="norm">Location: Somalia. Date of UN designation: 12 April 2010.</p><p class="norm">Other information: web link.</p></div></body></html>`
  const { entries } = parseRegime(html, { regime: "2099R0003" })
  assert.deepEqual([entries.length, entries[0].no, entries[0].names, entries[0].section], [1, "n:al-shabaab", ["Al-Shabaab", "Al-Shabab", "Shabaab"], "E"])
})

test("alias list after a.k.a.: full names split at commas, a surname-first pair does not", () => {
  assert.deepEqual(explodeName("NAZZARO Rinaldo (a.k.a. Norman Spear, Roman Wolf)"), ["NAZZARO Rinaldo", "Norman Spear", "Roman Wolf"])
  assert.deepEqual(explodeName("Yacub (a.k.a. Smith, John)"), ["Yacub", "Smith, John"])
})

test("good-quality aliases and formerly-known-as split off the name", () => {
  assert.deepEqual(explodeName("Peter Cherif (good quality alias: (a) Abu Hamza, (b) Peter Cherif Jr)"), ["Peter Cherif", "Abu Hamza", "Peter Cherif Jr"])
  assert.deepEqual(explodeName("Yeganeh Energy (formerly known as Yasa Part)"), ["Yeganeh Energy", "Yasa Part"])
})

test("variants: script parentheticals, spellings and ranks (persons only)", () => {
  assert.deepEqual(expandNames(["Issam (عصام) ANBOUBA (أنبوبا)"]), ["Issam (عصام) ANBOUBA (أنبوبا)", "Issam ANBOUBA", "عصام", "أنبوبا"])
  assert.ok(expandNames(["Alexander (Alexandr) BASTRYKIN"]).includes("Alexandr BASTRYKIN"))
  assert.ok(expandNames(["Alexander (Alexandr) BASTRYKIN"]).includes("Alexander BASTRYKIN"))
  assert.ok(expandNames(["Brigadier General Husam SUKKAR"], { person: true }).includes("Husam SUKKAR"))
  // slash alternates: split when scripts differ or both sides are 2+ words; "Myanmar/Burma" stays whole
  assert.ok(expandNames(["Stroytransgaz/Стройтрансгаз"]).includes("Стройтрансгаз"))
  const sac = expandNames(["State Administration Council (SAC)/State Security and Peace Commission (SSPC)"])
  assert.ok(sac.includes("State Administration Council (SAC)") && sac.includes("State Security and Peace Commission"))
  assert.deepEqual(expandNames(["Myanmar/Burma"]), ["Myanmar/Burma"])
  // patronymic dropped for persons; leading legal form dropped for entities
  assert.ok(expandNames(["Leanid Viachaslavavich ZHURAUSKI", "Леонид Вячеславович ЖУРАВСКИЙ"], { person: true }).includes("Leanid ZHURAUSKI"))
  assert.ok(expandNames(["Леонид Вячеславович ЖУРАВСКИЙ"], { person: true }).includes("Леонид ЖУРАВСКИЙ"))
  assert.ok(expandNames(["Maxim Yakovlevich MIKHOVICH"], { person: true }).includes("Maxim MIKHOVICH"))
  assert.ok(expandNames(["PUBLIC JOINT STOCK COMPANY ‘ZAVOD TULA’"]).includes("ZAVOD TULA"))
  assert.ok(expandNames(["ПУБЛИЧНОЕ АКЦИОНЕРНОЕ ОБЩЕСТВО ‘ЗАВОД ТУЛА’"]).includes("ЗАВОД ТУЛА"))
  assert.ok(!expandNames(["Jean Pierre Dupont"], { person: true }).includes("Jean Dupont")) // a middle name that is not a patronymic stays
  // an alias list printed as one string splits into the names the FSF lists separately
  const hesa = expandNames(["HESA, HESA Trade Center, HTC, IAMCO"])
  for (const n of ["HESA", "HESA Trade Center", "HTC", "IAMCO"]) assert.ok(hesa.includes(n), n)
  assert.ok(expandNames(["Aerospace Industries Organisation, AIO"]).includes("AIO"))
  assert.ok(expandNames(["Groupe Combattant Tunisien, (b), Groupe Islamiste Combattant Tunisien"]).includes("Groupe Islamiste Combattant Tunisien"))
  assert.ok(expandNames(["Oleg TSARIOV, Oleh Anatoliyovych TSAROV"], { person: true }).includes("Oleh Anatoliyovych TSAROV"))
  // negative controls: "SURNAME, Given" stays one name; one-word pieces, legal forms, places and address parts are not names
  const none = (names, bad, opts) => assert.ok(!expandNames(names, opts).includes(bad), bad)
  none(["DAGALO, Al-Goney Hamdan"], "Al-Goney Hamdan", { person: true })
  none(["AL KUNI, Amid Husain"], "AL KUNI", { person: true })
  none(["VAN DER BERG, Jan Pieter"], "Jan Pieter", { person: true })
  none(["Ayyoub, Ayub, Ayoub, Ayob"], "Ayub", { person: true })
  none(["Taha, Taher, Yasin, Aboud"], "Taha", { person: true })
  none(["PAO SEVERSTAL Address: 30 Mira Street, Moscow Region"], "Moscow Region")
  none(["Acme, LLC"], "LLC")
  none(["Фу Трейдинг, ООО"], "ООО")
  none(["Foo Trading, FZE"], "FZE")
  none(["Foo Bank, UAE"], "UAE")
  none(["Foo, Joint Stock Company"], "Joint Stock Company")
  none(["Sepah Bank, London Branch"], "London Branch")
  // particles stay, lower-case fragments go, an apostrophe is not a quote
  assert.ok(expandNames(["Foo Bar, al Hashim Abdul"]).includes("al Hashim Abdul"))
  none(["Foo Bar, the latest of the acts"], "the latest of the acts")
  assert.ok(expandNames(["Foo Bar Ahmed, Mu’ammar Gadhafi Ahmed"], { person: true }).includes("Mu’ammar Gadhafi Ahmed"))
  assert.ok(expandNames(["IRGC Brigadier-General Javad DARVISH-VAND"], { person: true }).includes("Javad DARVISH-VAND"))
  assert.ok(expandNames(["Lt. General Talal TLASS"], { person: true }).includes("Talal TLASS"))
  assert.deepEqual(expandNames(["General Electric Holding"], { person: false }), ["General Electric Holding"])
})

test("act: narrative numbered entries, numbered deletions, two-column entry tables, refs like 2024/386", () => {
  const p = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
  const html = `<html><body>${p("COUNCIL IMPLEMENTING REGULATION (EU) 2026/9 of 1 January 2026 implementing Regulation (EU) 2024/386", "oj-doc-ti")}
<div>${p("ANNEX", "oj-doc-ti")}${p("Annex I to Regulation (EU) 2024/386 is amended as follows:")}
<table><tr><td>${p("(1)")}</td><td>${p("the following entries are added under the heading ‘a) List of persons’:")}
<table><tr><td>${p("‘47.")}</td><td>${p("Charles SEMATAMA")}${p("(alias: Sebanyana)")}${p("Designation: Colonel DOB: 1975.")}</td></tr></table></td></tr></table>
<table><tr><td>${p("(2)")}</td><td>${p("in the section ‘A. Persons’, entries 1, 3 and 43 are deleted;")}</td></tr></table></div></body></html>`
  const a = parseAct(html, { celex: "32026R0009" })
  assert.deepEqual(a.targets, ["2024R0386"])
  assert.deepEqual(a.unsupported, [])
  const add = a.ops.find((o) => o.op === "add")
  assert.deepEqual(add.entries[0].names, ["Charles SEMATAMA", "Sebanyana"])
  assert.equal(add.section, "P")
  assert.deepEqual(a.ops.find((o) => o.op === "delete").numbers, ["1", "3", "43"])
})

test("quoted entity names: every quoted span is a name, apostrophes stay", () => {
  const { name, aliases } = splitHead("‘Gama’a al-Islamiyya’ (a.k.a. ‘Al-Gama’a al-Islamiyya’) (‘Islamic Group’ – ‘IG’).")
  assert.deepEqual([name, ...aliases], ["Gama’a al-Islamiyya", "Al-Gama’a al-Islamiyya", "Islamic Group", "IG"])
  assert.equal(splitHead("Sepanir: Sepanir is owned or controlled by KAA.").name, "Sepanir")
})

const fullListAct = (n) => `<html><body><p class="oj-doc-ti">COUNCIL IMPLEMENTING REGULATION (EU) 2026/9</p><p class="oj-doc-ti">implementing Article 7 of Regulation (EC) No 2580/2001</p>
<p>The list of persons in Annex II to Regulation (EC) No 2580/2001 is set out in the Annex to this Regulation.</p><p>30.7.2026</p>
<div id="anx_1"><p class="oj-doc-ti">ANNEX</p><p class="oj-ti-grseq-1">A. Natural persons</p>
${n.map((x, i) => `<table><tbody><tr><td></td><td><p class="oj-normal">${i + 1}.</p></td><td><span>${x}</span></td></tr></tbody></table>`).join("")}</div></body></html>`

test("full-list act re-adopts an annex: old entries not printed again are removed", () => {
  const act = parseAct(fullListAct(["ALPHA Anna (a.k.a. Ann Alpha), born 1.1.1970", "BETA Boris, born 2.2.1980"]), { celex: "32026R0009" })
  assert.equal(act.ops[0].op, "replaceAll")
  assert.equal(act.ops[0].entries.length, 2)
  const old = (no, n) => ({ regime: "2001R2580", annex: "II", section: "P", no, names: [n], table: 0 })
  const state = stateFrom([old("1", "ALPHA Anna"), old("2", "GAMMA Gus")])
  const res = applyAct(state, act, null)
  assert.deepEqual(res.conflicts, [])
  assert.deepEqual(res.removed.map((r) => r.names[0]), ["GAMMA Gus"])
  assert.deepEqual(entriesOf(state).map((e) => e.names[0]).sort(), ["ALPHA Anna", "BETA Boris"])
})

test("full-list replacement that would drop more than half the annex is refused", () => {
  const act = parseAct(fullListAct(["ALPHA Anna"]), { celex: "32026R0009" })
  const old = (no, n) => ({ regime: "2001R2580", annex: "II", section: "P", no, names: [n], table: 0 })
  const state = stateFrom([old("1", "ALPHA Anna"), old("2", "B B"), old("3", "C C")])
  assert.equal(applyAct(state, act, null).conflicts.length, 1)
})

test("names printed twice, and an a.k.a. label behind the cut description", () => {
  assert.equal(splitHead("Tiz Pars. Tiz Pars is a cover name for SHIG.").name, "Tiz Pars")
  assert.equal(splitHead("First East Export Bank, P.L.C. First East Export Bank, PLC is owned or controlled by Bank Mellat.").name, "First East Export Bank, P.L.C")
  const r = splitHead("Shahid Satarri Industries. Shahid Sattari Industries is owned or controlled by SBIG. Location: Tehran A.K.A.: Shahid Sattari Group Equipment Industries. Date of UN designation: 9.6.2010.")
  assert.ok(r.aliases.includes("Shahid Sattari Group Equipment Industries"))
  // "(original script: …)" before "A.k.a.:" must not end the name
  const k = splitHead("KHATIBA JAMA’AT AL-TAWHID WAL-JIHAD (KTJ) (original script: Катиба Джамаат) A.k.a.: a) JANNAT OSHIKLARI; b) Jama'at al-Tawhid wal-Jihad. Other information: x")
  assert.ok(k.aliases.includes("JANNAT OSHIKLARI"))
})

test("deletion by quoted entry text: matched by primary name, absent ones counted as already removed", () => {
  const html = `<html><body><p class="oj-doc-ti">COMMISSION IMPLEMENTING REGULATION (EU) 2026/7</p><p class="oj-doc-ti">amending Regulation (EC) No 881/2002</p><p>3.11.2026</p>
<div id="anx_1"><p class="oj-doc-ti">ANNEX</p><p>In Annex I to Regulation (EC) No 881/2002, the following entries under the heading ‘Natural persons’ are deleted:</p>
<p>(1)</p><p>‘Shafi Sultan Al-Ajmi (good quality alias: (a) Shafi al-Ajmi). Title: Doctor. Date of birth: 1.1.1973. Place of birth: Warah, Kuwait. Nationality: Kuwaiti.’</p>
<p>(2)</p><p>‘Iyad Khalil. Date of birth: 2.2.1970. Place of birth: Gaza. Nationality: Palestinian. Other information: x’</p></div></body></html>`
  const act = parseAct(html, { celex: "32026R0007" })
  assert.deepEqual(act.unsupported, [])
  assert.equal(act.ops[0].op, "deleteNamed")
  assert.deepEqual(act.ops[0].names, ["Shafi Sultan Al-Ajmi", "Iyad Khalil"])
  const state = stateFrom([{ regime: "2002R0881", annex: "I", section: "P", no: "n:iyad-khalil", names: ["Iyad Khalil"], table: 0 }])
  const res = applyAct(state, { ...act, ops: act.ops.map((o) => ({ ...o, regime: "2002R0881" })) }, null)
  assert.equal(res.deleted, 1)
  assert.equal(res.already, 1)
  assert.equal(entriesOf(state).length, 0)
})

test("quoted entity names: a plural possessive apostrophe does not close the quote", () => {
  assert.equal(splitHead("‘Al-Aqsa Martyrs’ Brigade’.").name, "Al-Aqsa Martyrs’ Brigade")
  const k = splitHead("‘Kurdistan Workers’ Party’ – ‘PKK’.")
  assert.deepEqual([k.name, ...k.aliases], ["Kurdistan Workers’ Party", "PKK"])
})

test("doubled-name rule never cuts at an alias label or an initial", () => {
  assert.deepEqual(splitHead("Abdullah Hassan (a.k.a. Abdullah Hasan). Date of birth: 1.1.1970").aliases, ["Abdullah Hasan"])
  assert.deepEqual(splitHead("Bank Melli Iran (f.k.a. Bank Melli). Address: x").aliases, ["Bank Melli"])
  assert.equal(splitHead("Mohammad J. Mohammadi. Date of birth: 1.1.1970").name, "Mohammad J. Mohammadi")
})

test("deleteNamed: primary name only, ambiguity and a missing entry in a newer act are conflicts", () => {
  const e = (no, names) => ({ regime: "R", annex: "I", section: "P", no, names, table: 0 })
  const op = (name) => ({ op: "deleteNamed", regime: "R", annex: "I", section: "P", names: [name] })
  // another person carries "Ali Hassan" only as an alias: must not be deleted
  const s1 = stateFrom([e("1", ["Ali HASSAN"]), e("2", ["Omar FARUK", "Ali HASSAN"])])
  const r1 = applyAct(s1, { celex: "C", ops: [op("Ali HASSAN")] }, null)
  assert.deepEqual(r1.conflicts, [])
  assert.deepEqual(entriesOf(s1).map((x) => x.names[0]), ["Omar FARUK"])
  // two entries with the same primary name: refuse
  const s2 = stateFrom([e("1", ["Ali HASSAN"]), e("2", ["Ali HASSAN"])])
  assert.equal(applyAct(s2, { celex: "C", ops: [op("Ali HASSAN")] }, null).conflicts.length, 1)
  // newer than the consolidation and not found: refuse; older: already removed
  assert.equal(applyAct(stateFrom([]), { celex: "C", newer: true, ops: [op("Nobody")] }, null).conflicts.length, 1)
  assert.equal(applyAct(stateFrom([]), { celex: "C", newer: false, ops: [op("Nobody")] }, null).already, 1)
})

test("given names and surname in two paragraphs join, also with a footnote marker or a three-word capitalised surname", () => {
  const html = annex({
    persons:
      row("1.", ["Alexander Alexandrovich", "SAMOFAL ►M17 (*1) ◄"]) +
      row("2.", ["Socorro Elizabeth", "HERNÁNDEZ DE HERNÁNDEZ"]) +
      row("3.", ["Given Names", "Mixed Case Surname"]) +
      row("4.", ["Given Names", "نام خانوادگی طولانی"]) +
      row("5.", ["Ivan Ivanovich", "PETROV ►C1 (*)"]) +
      row("6.", ["Ivan Ivanovich", "SIDOROV ►A1 (* 2) ◄"]),
    entities: row("1.", "ACME LTD"),
  })
  const { entries } = parseRegime(html, { regime: "2099R0001" })
  assert.ok(entries[0].names.includes("Alexander Alexandrovich SAMOFAL"))
  assert.ok(entries[1].names.includes("Socorro Elizabeth HERNÁNDEZ DE HERNÁNDEZ"))
  assert.ok(!entries[2].names.includes("Given Names Mixed Case Surname")) // 3-word surname only when capitalised
  assert.ok(!entries[3].names.includes("Given Names نام خانوادگی طولانی")) // uncased script is not "capitalised"
  assert.ok(entries[4].names.includes("Ivan Ivanovich PETROV")) // corrigendum marker + bare footnote
  assert.ok(entries[5].names.includes("Ivan Ivanovich SIDOROV")) // accession marker + "(* 2)"
})

test("a person annex printed as one paragraph (881/2002 Annex IA) is read, and an unparsed person annex is reported", () => {
  const one = `<html><body><div id="anx_IA"><p class="title-annex-1">ANNEX IA</p><p class="title-gr-seq-level-1"><span>Natural person referred to in Article 2(3a)</span></p>
<p class="norm">Usama Muhammed Awad <span>Bin Laden</span> (<span>alias</span> (a) Osama Bin Laden, (b) Ben Laden Usama). Title: Shaykh. Date of birth: 30.7.1957. Other information: deceased.</p></div></body></html>`
  const r = parseRegime(one, { regime: "2002R0881" })
  assert.deepEqual(r.entries.map((e) => e.names).flat(), ["Usama Muhammed Awad Bin Laden", "Osama Bin Laden", "Ben Laden Usama"])
  const none = `<html><body><div id="anx_II"><p class="title-annex-1">ANNEX II</p><p class="title-gr-seq-level-1">List of natural and legal persons</p><p class="norm">Some text without entries.</p></div></body></html>`
  assert.deepEqual(parseRegime(none, { regime: "2002R0881" }).known.failed.map((f) => f.id), ["II"])
})

const replaceAct = (pairs, instr = "The identifying data for the following entries under the heading ‘Natural persons’ in Annex I to Regulation (EC) No 881/2002 is amended as follows:") =>
  `<html><body><p class="oj-doc-ti">COMMISSION IMPLEMENTING REGULATION (EU) 2026/8</p><p class="oj-doc-ti">amending Regulation (EC) No 881/2002</p><p>21.12.2026</p>
<div id="anx_1"><p class="oj-doc-ti">ANNEX</p><p class="oj-normal">${instr}</p>${pairs
    .map(([old, nw], i) => `<table><tr><td><p>(${i + 1})</p></td><td><p>‘${old}’</p><p>is replaced by the following:</p><p>‘${nw}’</p></td></tr></table>`)
    .join("")}</div></body></html>`

test("replace by quoted entry text (881/2002 identifying data): old entry matched by primary name, new one takes its slot", () => {
  const html = replaceAct([
    ["Mohamed Lakhal (alias (a) Lased Ben Heni, (b) Mohamed Abu Abda). Date of birth: 5.2.1970. Nationality: Tunisian.", "Mohamed Lakhal (original script: محمد لكحل) (good quality alias: Lased Ben Heni; low quality alias: Mohamed Abu Abda). Date of birth: 5.2.1970. Nationality: Tunisian. Address: Tunisia."],
    ["Radi El Ayashi, (alias Mera'i). Date of birth: 2.1.1972.", "Radi El Ayashi (original script: راضي) (low quality alias: Mera'i). Date of birth: 2.1.1972. Address: Egypt."],
  ])
  const a = parseAct(html, { celex: "32026R0008" })
  assert.deepEqual(a.unsupported, [])
  assert.deepEqual(a.ops.map((o) => [o.op, o.oldName]), [["replaceNamed", "Mohamed Lakhal"], ["replaceNamed", "Radi El Ayashi"]])
  assert.equal(a.ops[0].section, "P")
  const e = (no, names) => ({ regime: "2002R0881", annex: "I", section: "P", no, names, table: 0 })
  const state = stateFrom([e("n:mohamed-lakhal", ["Mohamed Lakhal", "Lased Ben Heni", "Mohamed Abu Abda"]), e("n:radi", ["Radi El Ayashi", "Mera'i"]), e("n:other", ["Other Person"])])
  const res = applyAct(state, { ...a, newer: true }, null)
  assert.deepEqual(res.conflicts, [])
  assert.equal(res.replaced, 2)
  const got = Object.fromEntries(entriesOf(state).map((x) => [x.no, x.names]))
  assert.ok(got["n:mohamed-lakhal"].includes("Mohamed Abu Abda"), "an alias that moves to low quality is still screened")
  assert.deepEqual(got["n:other"], ["Other Person"])
})

test("replace by quoted entry text: a half-read pair, a missing, ambiguous or unrelated old entry never applies silently", () => {
  // old entry without its replacement: held back
  const half = parseAct(replaceAct([["Mohamed Lakhal. Date of birth: 1.1.1970.", "x"]]).replace(/<p>‘x’<\/p>/, ""), { celex: "32026R0008" })
  assert.equal(half.ops.length, 0)
  assert.equal(half.unsupported.length, 2) // the unread pair, and the instruction that ended with no pair
  const op = { op: "replaceNamed", regime: "R", annex: "I", section: "P", oldName: "Ali HASSAN", entry: { regime: "R", annex: "I", no: "", section: "P", names: ["Ali HASSAN", "Ali H"] } }
  const e = (no, names) => ({ regime: "R", annex: "I", section: "P", no, names, table: 0 })
  assert.equal(applyAct(stateFrom([]), { celex: "C", newer: true, ops: [op] }, null).conflicts.length, 1) // not there, newer act
  assert.equal(applyAct(stateFrom([]), { celex: "C", newer: false, ops: [op] }, null).already, 1) // not there, older act: consolidation has it
  assert.equal(applyAct(stateFrom([e("1", ["Ali HASSAN"]), e("2", ["Ali HASSAN"])]), { celex: "C", newer: true, ops: [op] }, null).conflicts.length, 1) // two matches
  // the replacement shares no name with the old entry: that is a different person, not a data change
  const other = { ...op, entry: { ...op.entry, names: ["Someone ELSE"] } }
  assert.equal(applyAct(stateFrom([e("1", ["Ali HASSAN"])]), { celex: "C", newer: true, ops: [other] }, null).conflicts.length, 1)
  // an alias matching another person's primary name does not select that person
  const s = stateFrom([e("1", ["Omar FARUK", "Ali HASSAN"])])
  assert.equal(applyAct(s, { celex: "C", newer: true, ops: [op] }, null).conflicts.length, 1)
})

test("replace by quoted entry text: an act dated before the consolidation never rolls back what a later act changed", () => {
  // The consolidation carries this act AND a later one that added the alias "Abu ALI". Replaying the older text would drop
  // that alias as an "explained" removal; it must count as already applied and leave the entry as the consolidation has it.
  const op = { op: "replaceNamed", regime: "R", annex: "I", section: "P", oldName: "Ali HASSAN", entry: { regime: "R", annex: "I", no: "", section: "P", names: ["Ali HASSAN", "Ali H"] }, text: "Ali HASSAN (alias Ali H)" }
  const e = (no, names) => ({ regime: "R", annex: "I", section: "P", no, names, table: 0 })
  const later = ["Ali HASSAN", "Ali H", "Abu ALI"]
  const older = stateFrom([e("1", later)])
  const r = applyAct(older, { celex: "C", newer: false, ops: [op] }, null)
  assert.deepEqual([r.conflicts, r.replaced, r.already, r.removed], [[], 0, 1, []]) // no wrong "explained removal"
  assert.deepEqual(entriesOf(older)[0].names, later)
  // control: the same act newer than the consolidation does apply (and drops the alias it no longer prints)
  const newer = stateFrom([e("1", later)])
  assert.equal(applyAct(newer, { celex: "C", newer: true, ops: [op] }, null).replaced, 1)
  assert.deepEqual(entriesOf(newer)[0].names, ["Ali HASSAN", "Ali H"])
})

test("replace by quoted entry text: 'born … in …' and '(formerly listed as)' qualifiers are not names; a name the act prints but the reader loses holds the act back", () => {
  const html = replaceAct([
    ["Mohamed Lakhal (alias (a) Lased Ben Heni, (b) Mohamed Aouani, (c) Abu Obeida). Date of birth: 5.2.1970.",
     "Mohamed Lakhal (good quality alias: (a) Lased Ben Heni, born 5.2.1969 in Tripoli, Libya, (b) Mohamed Aouani, born 5.2.1970 in Tunis, Tunisia (formerly listed as); low quality alias: (a) Abu Obeida). Date of birth: 5.2.1970."],
  ])
  const a = parseAct(html, { celex: "32026R0008" })
  assert.deepEqual(a.ops[0].entry.names.sort(), ["Abu Obeida", "Lased Ben Heni", "Mohamed Aouani", "Mohamed Lakhal"])
  const e = (no, names) => ({ regime: "2002R0881", annex: "I", section: "", no, names, table: 0 })
  const s = stateFrom([e("n:m", ["Mohamed Lakhal", "Lased Ben Heni", "Mohamed Aouani", "Abu Obeida"])])
  const ok = applyAct(s, { ...a, newer: true }, null)
  assert.deepEqual(ok.conflicts, []) // no section in the base entry: the act's heading still matches
  // the reader returns fewer names than the text prints: refused
  const bad = stateFrom([e("n:m", ["Mohamed Lakhal", "Lased Ben Heni", "Mohamed Aouani", "Abu Obeida"])])
  const op = { ...a.ops[0], entry: { ...a.ops[0].entry, names: ["Mohamed Lakhal", "Lased Ben Heni"] } }
  const r = applyAct(bad, { ...a, ops: [op], newer: true }, null)
  assert.equal(r.conflicts.length, 1)
  assert.match(r.conflicts[0], /still prints/)
  assert.equal(entriesOf(bad)[0].names.length, 4) // state untouched
})

test("replace by quoted entry text: nothing a pair did not read is cleared by a later good pair, and a replaced person is never also deleted", () => {
  const good = ["Radi El Ayashi. Date of birth: 2.1.1972.", "Radi El Ayashi (low quality alias: Mera'i). Date of birth: 2.1.1972."]
  // a half-read pair (no replacement entry) followed by a good pair: the good pair must not cancel it
  const halfThenGood = replaceAct([["Mohamed Lakhal. Date of birth: 1.1.1970.", "x"], good]).replace("<p>‘x’</p>", "")
  assert.ok(parseAct(halfThenGood, { celex: "32026R0008" }).unsupported.length >= 1)
  // replacement that does not close its quote in its own paragraph
  const open = replaceAct([["Mohamed Lakhal. Date of birth: 1.1.1970.", "Mohamed Lakhal (low quality alias: Abu Obeida)."]]).replace("Abu Obeida).’</p>", "Abu Obeida).</p>")
  assert.ok(parseAct(open, { celex: "32026R0008" }).unsupported.length >= 1)
  // an unread "added" instruction in the same act stays unread after a good pair
  const addThenPair = replaceAct([good]).replace('<p class="oj-normal">The identifying', '<p class="oj-normal">The following entry is added under the heading ‘Natural persons’ in Annex I to Regulation (EC) No 881/2002:</p><p>‘New PERSON (alias Nick). Date of birth: 1.1.1980.’</p><p class="oj-normal">The identifying')
  const a = parseAct(addThenPair, { celex: "32026R0008" })
  assert.ok(a.unsupported.length >= 1 || a.ops.some((o) => o.op === "add"), "the added person is either read or the act is held back")
  // deletion list, then a pair: the replaced person is not in the deletions
  const delThenPair = replaceAct([good]).replace('<p class="oj-normal">The identifying', '<p class="oj-normal">The following entries under the heading ‘Natural persons’ in Annex I to Regulation (EC) No 881/2002 are deleted:</p><p>‘Gone PERSON. Date of birth: 1.1.1960.’</p><p class="oj-normal">The identifying')
  const d = parseAct(delThenPair, { celex: "32026R0008" })
  assert.deepEqual(d.unsupported, [])
  assert.deepEqual(d.ops.filter((o) => o.op === "deleteNamed").flatMap((o) => o.names), ["Gone PERSON"])
  assert.equal(d.ops.filter((o) => o.op === "replaceNamed").length, 1)
})

test("replaceNamed guard: the text before tidy is what counts, and names the reader builds count as printed", () => {
  const e = (no, names) => ({ regime: "2002R0881", annex: "I", section: "", no, names, table: 0 })
  const op = (names, text) => ({ op: "replaceNamed", regime: "2002R0881", annex: "I", section: "P", oldName: "Munir ADANOV", entry: { regime: "2002R0881", annex: "I", no: "", section: "P", names }, text })
  // alias list inside the name: "Mounir ADANOV" is never printed word for word
  const s1 = stateFrom([e("n:m", ["Munir ADANOV", "Mounir ADANOV"])])
  assert.equal(applyAct(s1, { celex: "C", newer: true, ops: [op(["Munir ADANOV"], "Munir (a.k.a. Mounir) ADANOV. Date of birth: 1.1.1970.")] }, null).conflicts.length, 1)
  // a name truly retired (words nowhere in the new text) is allowed and explained
  const s2 = stateFrom([e("n:m", ["Munir ADANOV", "Old Alias"])])
  const r2 = applyAct(s2, { celex: "C", newer: true, ops: [op(["Munir ADANOV"], "Munir ADANOV. Date of birth: 1.1.1970.")] }, null)
  assert.deepEqual(r2.conflicts, [])
  assert.deepEqual(r2.removed, [{ key: "2002R0881|I|-|n:m", names: ["Old Alias"] }])
})

test("actNewer: a consolidation carries what is in force by its date, so entry into force decides over the OJ date", () => {
  // published on the consolidation date but in force the day after: NOT in it (the old OJ-date rule said it was)
  assert.equal(actNewer("2099-01-01", "2099-01-02", "2099-01-01"), true)
  // published earlier, in force by the date: in it
  assert.equal(actNewer("2098-12-20", "2099-01-01", "2099-01-01"), false)
  // no known entry into force: the OJ date stands in, as before
  assert.equal(actNewer("2099-01-01", null, "2099-01-01"), false)
  assert.equal(actNewer("2099-01-02", undefined, "2099-01-01"), true)
  assert.equal(actNewer(null, null, "2099-01-01"), true) // undated: treated as newer, fail-closed
})

test("act: a goods list printed as numbered points (CAS numbers) is not read as names; a mixed list still is", () => {
  const p = (t, c = "oj-normal") => `<p class="${c}">${t}</p>`
  const act = (rows) => `<html><body>${p("COUNCIL IMPLEMENTING REGULATION (EU) 2026/9 of 1 January 2026 amending Regulation (EC) No 765/2006", "oj-doc-ti")}
<div>${p("ANNEX", "oj-doc-ti")}${p("Annex Va to Regulation (EC) No 765/2006 is replaced by the following:")}
<table>${rows.map(([n, t]) => `<tr><td>${p(n)}</td><td>${p(t)}</td></tr>`).join("")}</table></div></body></html>`
  const goods = parseAct(act([["‘1.", "Ethylenediaminetetraacetic acid (EDTA) (CAS 60-00-4);"], ["2.", "Disodium salt of EDTA (CAS 139-33-3 and CAS 6381-92-6)’"]]), { celex: "32026R0009" })
  assert.deepEqual(goods.ops, [])
  assert.deepEqual(goods.unsupported, [])
  assert.deepEqual(goods.notNames, [{ reason: "goods list (every point has a CAS number)", regime: "2006R0765", annex: "Va", points: ["1", "2"] }])
  // Negative control: one point without a CAS number keeps the whole batch as entries (extra hits, never a lost name).
  const mixed = parseAct(act([["‘1.", "Ethylenediaminetetraacetic acid (EDTA) (CAS 60-00-4);"], ["2.", "Ivan PETROV, born 1.1.1970’"]]), { celex: "32026R0009" })
  assert.equal(mixed.ops.length, 1)
  assert.equal(mixed.ops[0].entries.length, 2)
  assert.deepEqual(mixed.notNames, [])
})

test("replaceNamed C2/C3: the replaced entry keeps its chain and listing date; a lost date of birth refuses the act", () => {
  const base = { regime: "R", annex: "I", section: "P", no: "1", table: 0, names: ["Ali HASSAN", "Ali H"], dob: ["1.1.1970"], listedOn: "2015-03-02", lineage: { celex: "OLD", marker: "act", ojDate: "2015-03-02" } }
  const op = (dob, text) => ({ op: "replaceNamed", regime: "R", annex: "I", section: "P", oldName: "Ali HASSAN", entry: { regime: "R", annex: "I", no: "", section: "P", names: ["Ali HASSAN", "Ali H"], dob, listedOn: "" }, text })
  const act = (o) => ({ celex: "NEW", ojDate: "2026-12-22", newer: true, ops: [o] })
  // C2: lineage points back to the replaced entry, the original listing date survives
  const s = stateFrom([{ ...base }])
  const r = applyAct(s, act(op(["1.1.1970"], "Ali HASSAN (alias Ali H). Date of birth: 1.1.1970.")), null)
  assert.deepEqual(r.conflicts, [])
  const e = entriesOf(s)[0]
  assert.equal(e.lineage.celex, "NEW")
  assert.equal(e.lineage.replaces.celex, "OLD")
  assert.equal(e.listedOn, "2015-03-02")
  assert.deepEqual(r.replacements.map((x) => [x.celex, x.dobBefore, x.dobAfter]), [["NEW", ["1.1.1970"], ["1.1.1970"]]])
  // a base entry with no act marker is recorded as the base
  const s0 = stateFrom([{ ...base, lineage: null }])
  applyAct(s0, act(op(["1.1.1970"], "Ali HASSAN (alias Ali H). Date of birth: 1.1.1970.")), null)
  assert.deepEqual(entriesOf(s0)[0].lineage.replaces, { marker: "base" })
  // C3: the replacement has no date of birth at all: refused, state untouched
  const lost = stateFrom([{ ...base }])
  const rl = applyAct(lost, act(op([], "Ali HASSAN (alias Ali H).")), null)
  assert.match(rl.conflicts[0], /drops the date of birth/)
  assert.equal(entriesOf(lost)[0].lineage.celex, "OLD")
  // C3: the act still prints the old date but the reader returned another: refused
  const parsed = stateFrom([{ ...base }])
  const rp = applyAct(parsed, act(op(["2.2.1971"], "Ali HASSAN (alias Ali H). Date of birth: 1.1.1970; 2.2.1971.")), null)
  assert.match(rp.conflicts[0], /still prints a date of birth/)
  // C3: a corrected date (old one no longer printed, new one present) applies and is recorded
  const fixed = stateFrom([{ ...base }])
  const rf = applyAct(fixed, act(op(["1.1.1971"], "Ali HASSAN (alias Ali H). Date of birth: 1.1.1971.")), null)
  assert.deepEqual([rf.conflicts, rf.replacements[0].dobLost], [[], ["1.1.1970", "1970"]])
})

test("deleteNamed C9: an entry with no section (881/2002) is deleted under any heading; a newer act with no match is refused, not silently skipped", () => {
  const e = (section, names) => ({ regime: "2002R0881", annex: "I", section, no: "n:" + names[0], names, table: 0 })
  const op = { op: "deleteNamed", regime: "2002R0881", annex: "I", section: "P", names: ["Gone PERSON"] }
  const s = stateFrom([e("", ["Gone PERSON"]), e("", ["Other PERSON"])])
  const r = applyAct(s, { celex: "C", newer: true, ops: [op] }, null)
  assert.deepEqual([r.conflicts, r.deleted], [[], 1])
  assert.deepEqual(entriesOf(s).map((x) => x.names[0]), ["Other PERSON"])
  // a section that DOES differ still does not match (a different table)
  const t = stateFrom([e("E", ["Gone PERSON"])])
  assert.equal(applyAct(t, { celex: "C", newer: true, ops: [op] }, null).conflicts.length, 1)
  // the person is not there at all and the act is newer: refused
  assert.equal(applyAct(stateFrom([]), { celex: "C", newer: true, ops: [op] }, null).conflicts.length, 1)
})

test("table layout: 'Alias:' / 'a.k.a.:' lines in the Identifying-information column are names (2018/1542, 2019/796)", () => {
  const html = annex({
    persons: row("6.", "Anatoliy CHEPIGA", "a.k.a.: Ruslan BOSHIROV"),
    entities: row("6.", "Emennet Pasargad", ["Alias: Anzu Team, Holy Souls, Haywire Kitten", "Place of registration: Iran"]) + row("7.", "Plain Co", "Address: 1 Main St; Alias of nothing") + row("8.", "Other Co", "DOB: 1.1.1970 Alias: Late Co Gender: male"),
  })
  const { entries } = parseRegime(html, { regime: "2019R0796" })
  const names = entries.map((e) => e.names)
  assert.deepEqual(names[0], ["Anatoliy CHEPIGA", "Ruslan BOSHIROV"])
  // the list stays one string here, like the flow path; variants.mjs splits it into the names the FSF prints separately
  assert.deepEqual(names[1], ["Emennet Pasargad", "Anzu Team, Holy Souls, Haywire Kitten"])
  for (const n of ["Anzu Team", "Holy Souls", "Haywire Kitten"]) assert.ok(expandNames(names[1]).includes(n), n)
  assert.deepEqual(names[2], ["Plain Co"]) // no label with a colon: nothing read (negative control)
  assert.deepEqual(names[3], ["Other Co", "Late Co"]) // the list ends at the next data label
  assert.equal(entries[1].no, "6") // numbering untouched
  const sep = parseRegime(annex({ persons: "", entities: row("6.", "Split Label Ltd", ["Alias:", "One Name, Two Name", "Place of registration: Iran"]) }), { regime: "2019R0796" }).entries[0].names
  assert.deepEqual(sep, ["Split Label Ltd", "One Name, Two Name"]) // label and list in two paragraphs
  const q = parseRegime(annex({ persons: row("20.", "Some PERSON", "a.k.a.: ‘Bentley’, ‘Alex Konor’ DOB: 30.1.1983 POB: USSR"), entities: "" }), { regime: "2019R0796" }).entries[0].names
  assert.deepEqual(q, ["Some PERSON", "Bentley", "Alex Konor"]) // quoted spans split, the list ends at DOB
})

test("nameId caps the name slug so the entry id stays under the apps' limit", () => {
  const seen = new Map()
  const long = "Very Long Name ".repeat(40)
  const a = nameId(long, seen)
  assert.ok(a.length <= 152)
  assert.doesNotMatch(a, /-$/)
  assert.equal(nameId(long + "other", seen), `${a}#2`)
})
