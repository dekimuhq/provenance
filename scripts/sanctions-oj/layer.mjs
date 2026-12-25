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

/** The dates (d.m.yyyy) and years in the leading part of parsed `dob` strings, before the next field (place of birth, nationality, …). */
const dobTokens = (dobs) => [...new Set(dobs.flatMap((d) => {
  const head = d.split(/Place of birth|Nationality|Address|Passport|National identification|Other information|Date of designation/i)[0]
  return [...head.matchAll(/\d{1,2}\.\d{1,2}\.\d{4}|\d{4}/g)].flatMap((m) => (m[0].length === 4 ? [m[0]] : [m[0], m[0].slice(-4)]))
}))]

/**
 * Is an act newer than a consolidation dated `consDate`? A consolidated version carries the amendments IN FORCE by its
 * date, so a known entry-into-force date decides. Only without one does the OJ date stand in (never a guessed "day after":
 * that would call every act published on the consolidation date newer and turn its already-applied deletions red).
 */
export const actNewer = (ojDate, effective, consDate) => (effective ? effective > consDate : !(ojDate && ojDate <= consDate))

export const keyOf =(regime, annex, section, no) => `${regime}|${annex}|${section || "-"}|${no}`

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
  const replacements = [] // replaceNamed before/after (names lost, dates of birth), kept in report.json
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
      // 881/2002 prints one list with no sections: an entry without a section matches whatever heading the act names (as in replaceNamed).
        const hits = [...staged.entries()].filter(([k, v]) => k.startsWith(prefix) && (!op.section || !v[0].section || v[0].section === op.section) && v.some((x) => norm(x.names[0] ?? "") === norm(name)))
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
    if (op.op === "replaceNamed") {
      // "‘OLD entry’ is replaced by the following: ‘NEW entry’", no entry number: the old entry is matched by its primary name
      // within the annex (and section). The new entry takes the old one's slot, so nothing but that entry changes. The act is
      // refused when the old entry is not there exactly once, or when the new one drops the old primary name AND every old alias
      // would leave the list (a rename keeps the old name as an alias; a replacement that loses all of them is not a data change).
      // Dated before the consolidation: the consolidation already carries this text and whatever later acts changed in the
      // entry, so replaying it could only roll that back (and file a later-added alias as an "explained" removal).
      // Same rule as replaceAll in build.mjs. `newer` unset (a direct caller) keeps the old behaviour.
      if (act.newer === false) {
        stats.already++
        continue
      }
      const prefix = `${op.regime}|${op.annex}|`
      // 881/2002 prints one list with no sections: an entry without a section matches whatever heading the act names.
      const hits = [...staged.entries()].filter(([k, v]) => k.startsWith(prefix) && (!op.section || !v[0].section || v[0].section === op.section) && v.some((x) => norm(x.names[0] ?? "") === norm(op.oldName)))
      const done = [...staged.entries()].filter(([k, v]) => k.startsWith(prefix) && v.length === 1 && v[0].lineage?.celex === act.celex && norm(v[0].names[0] ?? "") === norm(op.entry.names[0] ?? ""))
      if (hits.length > 1) conflicts.push(`replaceNamed ${prefix}: "${op.oldName}" matches ${hits.length} entries`)
      else if (!hits.length) {
        // Older than the consolidation: it already carries the new text. Newer: the old entry must be there.
        if (act.newer && !done.length) conflicts.push(`replaceNamed ${prefix}: "${op.oldName}" not found`)
        else stats.already++
      } else {
        const [k, cur] = hits[0]
        if (cur.length > 1) conflicts.push(`replaceNamed ${k}: ambiguous across tables`)
        else if (!op.entry.names.length) conflicts.push(`replaceNamed ${k}: replacement has no names`)
        else {
          const kept = new Set(op.entry.names.map(norm))
          const lost = cur[0].names.filter((n) => !kept.has(norm(n)))
          // A name the act still prints but the reader did not return is a parser loss, never a retirement: screening must not shrink silently.
          // Names the reader builds (alias lists inside a name, "1: ABU 2: ZAYD") are not printed word for word: a name whose words all appear counts as printed.
          const printed = norm(op.text ?? "")
          const words = new Set(printed.split(/[^\p{L}\p{N}]+/u).filter(Boolean))
          const mentioned = (n) => printed.includes(norm(n)) || norm(n).split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((w) => words.has(w))
          const dropped = lost.filter(mentioned)
          if (lost.length === cur[0].names.length) conflicts.push(`replaceNamed ${k}: replacement shares no name with "${op.oldName}"`)
          else if (dropped.length) conflicts.push(`replaceNamed ${k}: the act still prints ${dropped.map((n) => `"${n}"`).join(", ")} but the reader lost it`)
          else {
            // Dates of birth (route 2 condition C3). The parsed `dob` is the text after "Date of birth", so only its leading part (up to the
            // next field) holds dates: compare the dates and years in it. One the replacement drops with no date in its place, or one the act
            // still prints but the reader lost, refuses the act. A corrected date (old one not printed any more, new one present) applies and
            // is kept in `replacements` for review.
            const dobBefore = cur[0].dob ?? []
            const dobAfter = op.entry.dob ?? []
            const before = dobTokens(dobBefore)
            const after = dobTokens(dobAfter)
            const dobLost = before.filter((t) => !after.includes(t))
            if (dobLost.length && !after.length) {
              conflicts.push(`replaceNamed ${k}: the replacement drops the date of birth`)
              continue
            }
            if (dobLost.some((t) => printed.includes(t))) {
              conflicts.push(`replaceNamed ${k}: the act still prints a date of birth but the reader lost it`)
              continue
            }
            // Lineage (condition C2): the entry keeps the chain to what it replaced, and its original listing date.
            staged.set(k, [{ ...op.entry, no: cur[0].no, section: cur[0].section, table: cur[0].table, listedOn: op.entry.listedOn || cur[0].listedOn || "", lineage: { ...lineage, replaces: cur[0].lineage ?? { marker: "base" } } }])
            replacements.push({ key: k, celex: act.celex, namesLost: lost, dobLost, dobBefore, dobAfter })
            stats.replaced++
            // Names the act drops from this entry (an alias retired, a spelling corrected) are explained removals for the FSF comparison.
            if (lost.length) removed.push({ key: k, names: lost })
          }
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
  return { ...stats, removed, replacements, conflicts: [] }
}

export const entriesOf = (state) => [...state.map.values()].flat()
