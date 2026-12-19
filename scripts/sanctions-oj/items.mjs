// Flatten one annex container into an ordered list of items the entry parsers read:
//   {k:"mark", lineage}            amendment marker (▼M12 → act CELEX)
//   {k:"p", cls, text}             paragraph
//   {k:"list", no, text}           grid-list row: marker column ("—", "(1)", "1.") + body
//   {k:"table", rows:[[{text,paras[]}]]}  table; modref/single-cell rows become {mark}
import { cls, isEl, text } from "./html.mjs"

export function lineageOf(n) {
  const a = (function find(x) {
    if (x.tag === "a" && /celex\//.test(x.attrs.href ?? "")) return x
    for (const c of x.children ?? []) {
      const r = find(c)
      if (r) return r
    }
  })(n)
  const marker = text(n).match(/[▼►][A-Z]\d+/)?.[0] ?? "▼"
  if (!a) return { celex: null, note: "", marker }
  return { celex: a.attrs.href.match(/celex\/([^"?#]+)/)[1], note: a.attrs.title ?? "", marker }
}

export const paras = (cell) => {
  const ps = []
  const go = (n) => {
    if (n.tag === "p") {
      const t = text(n)
      if (t) ps.push(t)
    } else for (const c of n.children ?? []) if (isEl(c)) go(c)
  }
  go(cell)
  return ps.length ? ps : text(cell) ? [text(cell)] : []
}

export function tableRows(table) {
  const rows = []
  const trs = (function rowsOf(x, acc = []) {
    for (const k of x.children ?? []) {
      if (k.tag === "tr") acc.push(k)
      else if (isEl(k) && k.tag !== "table") rowsOf(k, acc)
    }
    return acc
  })(table)
  for (const tr of trs) {
    const cells = tr.children.filter((k) => k.tag === "td" || k.tag === "th").map((k) => ({ text: text(k), paras: paras(k) }))
    if (!cells.length) continue
    if (cells.length === 1 && /[▼►][A-Z]\d+/.test(cells[0].text)) rows.push({ mark: lineageOf(tr) })
    else rows.push(cells)
  }
  return rows
}

const hasP = (x) => (x.children ?? []).some((k) => isEl(k) && (k.tag === "p" || hasP(k)))

export function flatten(annex) {
  const out = []
  const go = (n) => {
    for (const c of n.children) {
      if (!isEl(c)) continue
      const cl = cls(c)
      if (c.tag === "table") {
        out.push({ k: "table", rows: tableRows(c) })
      } else if (c.tag === "p") {
        if (cl.includes("modref")) out.push({ k: "mark", lineage: lineageOf(c) })
        else out.push({ k: "p", cls: cl.join(" "), text: text(c) })
      } else if (c.tag === "div" && cl.includes("list") && !cl.some((x) => /grid-list-column/.test(x)) && !hasP(c)) {
        // Bare "list" row outside a grid: 881/2002 and others render amended entries this way.
        // A list div that wraps paragraphs is descended into instead (267/2012 annex VIII).
        out.push({ k: "list", no: "—", text: text(c), paras: paras(c) })
      } else if (cl.includes("grid-container")) {
        const [c1, c2] = [c.children.find((k) => cls(k).some((x) => /grid-list-column-1/.test(x))), c.children.find((k) => cls(k).some((x) => /grid-list-column-2/.test(x)))]
        if (c1 && c2 && (/[▼►]/.test(text(c2)) || (function hasTable(x) { return x.tag === "table" || (x.children ?? []).some((k) => isEl(k) && hasTable(k)) })(c2))) go(c2)
        else if (c1 && c2) out.push({ k: "list", no: text(c1), text: text(c2), paras: paras(c2) })
        else go(c)
      } else go(c)
    }
  }
  go(annex)
  return out
}
