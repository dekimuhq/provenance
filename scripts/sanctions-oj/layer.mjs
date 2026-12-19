// Apply parsed amending-act operations (act.mjs) to the entries parsed from a consolidated base (parse.mjs).
// Every operation is accounted for: a replace must match exactly the entries it names, a delete must hit
// existing entries, an add must not collide with a different entry. Anything else is a conflict, and the
// act is not applied (build.mjs reports it as unparsed: the list ages, the founder is paged).
const norm = (s) => s.toLowerCase().replace(/[‘’“”"'`´]/g, "").replace(/\s+/g, " ").trim()
const same = (a, b) => {
  const [x, y] = [a.map(norm).sort(), b.map(norm).sort()]
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/** Exact key first; when the act names no section, any single entry with that annex + number. */
function find(map, regime, annex, section, no) {
  const exact = map.get(keyOf(regime, annex, section, no))
  if (exact || section) return { key: keyOf(regime, annex, section, no), cur: exact }
  const hits = [...map.entries()].filter(([k]) => k.startsWith(`${regime}|${annex}|`) && k.endsWith(`|${no}`))
  if (hits.length === 1) return { key: hits[0][0], cur: hits[0][1] }
  return { key: keyOf(regime, annex, section, no), cur: hits.length ? hits.flatMap(([, v]) => v) : undefined }
}

export const keyOf = (regime, annex, section, no) => `${regime}|${annex}|${section || "-"}|${no}`

/** @returns {{map: Map<string, object[]>}} key → entries (more than one = ambiguous across tables) */
export function stateFrom(entries) {
  const map = new Map()
  for (const e of entries) {
    const k = keyOf(e.regime, e.annex, e.section, e.no)
    ;(map.get(k) ?? map.set(k, []).get(k)).push(e)
  }
  return { map }
}

/**
 * Apply one act to a state. Returns {applied, already, conflicts[]}; mutates the state only when there
 * are no conflicts (all-or-nothing per act).
 */
export function applyAct(state, act, meta) {
  const staged = new Map(state.map)
  const stats = { added: 0, replaced: 0, deleted: 0, already: 0 }
  const removed = [] // entries this act deletes: the build keeps them as the explanation for an FSF entry route 2 lacks
  const conflicts = []
  const lineage = { celex: act.celex, marker: "act", ojDate: meta?.ojDate ?? act.ojDate, effective: meta?.effective ?? null, eli: meta?.eli ?? null }
  for (const op of act.ops) {
    if (op.op === "delete") {
      for (const no of op.numbers) {
        const { key: k, cur } = find(staged, op.regime, op.annex, op.section, no)
        if (!cur) {
          stats.already++ // not present: an earlier consolidation or act already removed it
          if (op.labels?.[no]) removed.push({ key: k, names: [op.labels[no]], already: true })
        }
        else if (cur.length > 1) conflicts.push(`delete ${k}: ambiguous across tables`)
        else {
          removed.push({ key: k, names: cur[0].names })
          staged.delete(k)
          stats.deleted++
        }
      }
      continue
    }
    if (op.op === "deleteNamed") {
      // An entry printed in full, no number: matched by its primary name within the annex and section.
      const prefix = `${op.regime}|${op.annex}|`
      for (const name of op.names) {
        // Primary name only: an alias that equals another person's name must not delete that person.
        const hits = [...staged.entries()].filter(([k, v]) => k.startsWith(prefix) && (!op.section || v[0].section === op.section) && v.some((x) => norm(x.names[0] ?? "") === norm(name)))
        if (hits.length > 1) conflicts.push(`deleteNamed ${prefix}: "${name}" matches ${hits.length} entries`)
        else if (!hits.length) {
          // Older than the consolidation: it already reflects the deletion. Newer: the entry should be there to delete.
          if (act.newer) conflicts.push(`deleteNamed ${prefix}: "${name}" not found`)
          else {
            stats.already++
            removed.push({ key: `${prefix}${name}`, names: [name], already: true })
          }
        } else {
          const [k, v] = hits[0]
          removed.push({ key: k, names: v[0].names })
          staged.delete(k)
          stats.deleted++
        }
      }
      continue
    }
    if (op.op === "replaceAll") {
      // The act re-adopts the whole annex: every entry not named again is gone from this act's entry into force.
      const prefix = `${op.regime}|${op.annex}|`
      const old = [...staged.entries()].filter(([k]) => k.startsWith(prefix))
      if (!op.entries.length || op.entries.length < old.length / 2) {
        conflicts.push(`replaceAll ${prefix}: new list has ${op.entries.length} entries, annex holds ${old.length}`)
        continue
      }
      const keep = new Set(op.entries.flatMap((e) => e.names.map(norm)))
      for (const [k, v] of old) {
        if (!v.some((x) => x.names.some((n) => keep.has(norm(n))))) removed.push({ key: k, names: v[0].names })
        staged.delete(k)
      }
      for (const e of op.entries) {
        const k = keyOf(op.regime, op.annex, e.section, e.no)
        if (staged.has(k)) conflicts.push(`replaceAll ${k}: entry printed twice`)
        else (staged.set(k, [{ ...e, lineage }]), stats.replaced++)
      }
      continue
    }
    for (const e of op.entries) {
      const { key: k, cur } = find(staged, op.regime, op.annex, e.section || op.section, e.no)
      const next = { ...e, section: e.section || op.section, lineage }
      if (op.op === "add") {
        if (!cur) {
          staged.set(k, [next])
          stats.added++
        } else if (cur.length === 1 && (same(cur[0].names, e.names) || cur[0].lineage?.celex === act.celex)) stats.already++ // the consolidation already carries this act's entry (its ▼ marker names the act)
        else conflicts.push(`add ${k}: slot already holds a different entry (${cur[0].names[0]} vs ${e.names[0]})`)
      } else if (op.op === "replace") {
        if (!cur) conflicts.push(`replace ${k}: no entry to replace (${e.names[0]})`)
        else if (cur.length > 1) conflicts.push(`replace ${k}: ambiguous across tables`)
        else if (same(cur[0].names, e.names) && cur[0].lineage?.celex === act.celex) stats.already++
        else {
          staged.set(k, [{ ...next, section: cur[0].section, table: cur[0].table }])
          stats.replaced++
        }
      }
    }
  }
  if (conflicts.length) return { ...stats, conflicts }
  state.map = staged
  return { ...stats, removed, conflicts: [] }
}

export const entriesOf = (state) => [...state.map.values()].flat()
