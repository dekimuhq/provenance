import assert from "node:assert/strict"
import test from "node:test"
import { expandNames, isJunkName } from "../variants.mjs"

test("derived: only pieces split out of an alias list are tagged, with the listed name as parent", () => {
  const derived = new Map()
  const listed = "HESA, HESA Trade Center, HTC, IAMCO"
  const out = expandNames([listed], { person: false, derived })
  assert.ok(out.includes(listed), "the original stays")
  assert.ok(out.includes("HESA Trade Center"))
  assert.equal(derived.get("HESA Trade Center"), listed)
  assert.equal(derived.get("HTC"), listed)
  assert.ok(!derived.has(listed), "the original is never tagged")
})

test("derived: other variants (title strip, parenthetical script) are not tagged derived-split", () => {
  const derived = new Map()
  const out = expandNames(["Brigadier General Husam SUKKAR", "Issam ANBOUBA (أنبوبا)"], { person: true, derived })
  assert.ok(out.includes("Husam SUKKAR"))
  assert.equal(derived.size, 0)
})

test("derived: a piece that is also a listed name is not tagged", () => {
  const derived = new Map()
  expandNames(["Acme Trading Co, Acme Holdings", "Acme Holdings"], { derived })
  assert.ok(!derived.has("Acme Holdings"))
})

test("no derived map: same output as before", () => {
  assert.deepEqual(expandNames(["HESA, HESA Trade Center, HTC"]), expandNames(["HESA, HESA Trade Center, HTC"], { derived: new Map() }))
})

test("isJunkName: stopwords, legal forms (any script lookalike), enumerators and single characters are not names", () => {
  for (const j of ["a.k.a.", "born", "alt", "initials", "third", "III (third)", "Dr", "Ltd", "OOO", "ООО", "OАО", "ПAО", "AO", "and", "or", "C", "c", "", "-"]) assert.ok(isJunkName(j), j)
  // N7: language and script labels, and the Russian legal-form words (also with a Latin lookalike letter), are not names.
  for (const j of ["spelling", "spelling in Burmese)", "Russian:", "Ukrainian:", "Aкционерное", "Oбщество", "Акционерное общество", "Japanese)", "Khmer)", "Serbian:", "Text of image"]) assert.ok(isJunkName(j), j)
  // ... but a name that carries one of those words next to a real one stays.
  for (const j of ["Russian Railways", "Korean Air", "Chinese Jade", "Общество Мемориал", "Image Group", "Text Media"]) assert.ok(!isJunkName(j), j)
})

test("isJunkName: real short names and acronyms stay", () => {
  for (const k of ["NPA", "IIB", "LJ", "JuA", "AAC", "HTX", "ADF", "ЛИ", "ЛНР", "ZAO IA", "Q7x", "А7", "E. S. Co", "香港", "Ali", "OOO Gazprom", "Dr Husam SUKKAR"]) assert.ok(!isJunkName(k), k)
})
