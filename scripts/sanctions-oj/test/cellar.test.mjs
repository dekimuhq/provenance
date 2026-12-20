import assert from "node:assert/strict"
import test from "node:test"
import { permanent, withRetry } from "../cellar.mjs"

const quiet = () => { const o = console.error; console.error = () => {}; return () => { console.error = o } }

test("withRetry: a timeout is retried and the second try wins", async () => {
  const restore = quiet()
  let n = 0
  const got = await withRetry("t", async () => { if (++n < 2) throw new DOMException("t", "TimeoutError"); return "ok" }, [1, 1])
  restore()
  assert.equal(got, "ok"); assert.equal(n, 2)
})

test("withRetry: gives up after the waits are spent and rethrows the last error", async () => {
  const restore = quiet()
  let n = 0
  await assert.rejects(withRetry("t", async () => { n++; throw new Error("boom") }, [1, 1]), /boom/)
  restore()
  assert.equal(n, 3)
})

test("withRetry: a permanent error (4xx) is never retried", async () => {
  let n = 0
  await assert.rejects(withRetry("t", async () => { n++; throw permanent("cellar 400") }, [1, 1]), /cellar 400/)
  assert.equal(n, 1)
})
