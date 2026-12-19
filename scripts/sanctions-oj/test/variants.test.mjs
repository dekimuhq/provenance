import assert from "node:assert/strict"
import test from "node:test"
import { expandNames } from "../variants.mjs"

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
