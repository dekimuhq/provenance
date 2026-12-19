// Tolerant XHTML/HTML tree builder for Cellar documents. No dependencies.
// Not a browser parser: it handles what EUR-Lex emits (well-formed XHTML, a few void tags,
// entities, comments) and never throws on odd input; unmatched close tags are ignored.
const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")

export { decode }

const VOID = new Set(["br", "hr", "img", "col", "meta", "link", "input", "area", "base", "wbr"])
const RAW = new Set(["script", "style"])

/** @returns {{tag:string, attrs:Record<string,string>, children:any[], parent:any}} root node */
export function parseHtml(html) {
  const root = { tag: "#root", attrs: {}, children: [], parent: null }
  let cur = root
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/gi
  let last = 0
  const pushText = (t) => {
    if (t) cur.children.push({ tag: "#text", text: decode(t), parent: cur })
  }
  for (let m; (m = re.exec(html)); ) {
    pushText(html.slice(last, m.index))
    last = re.lastIndex
    if (m[1]) {
      const tag = m[1].toLowerCase()
      // close to the nearest open element of that name; ignore if none
      for (let n = cur; n && n !== root; n = n.parent) {
        if (n.tag === tag) {
          cur = n.parent
          break
        }
      }
    } else if (m[2]) {
      const tag = m[2].toLowerCase()
      const attrs = {}
      for (const a of m[3].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1].toLowerCase()] = decode(a[2] ?? a[3] ?? "")
      const node = { tag, attrs, children: [], parent: cur }
      cur.children.push(node)
      if (RAW.has(tag) && !m[4]) {
        const end = html.toLowerCase().indexOf(`</${tag}`, last)
        last = re.lastIndex = end < 0 ? html.length : end
      } else if (!VOID.has(tag) && !m[4]) cur = node
    }
  }
  pushText(html.slice(last))
  return root
}

export const isEl = (n) => n.tag && n.tag[0] !== "#"
export const cls = (n) => (n.attrs?.class ?? "").split(/\s+/).filter(Boolean)

/** Whitespace-normalised text of a node. Block elements separate with a space. */
export function textOf(n) {
  if (n.tag === "#text") return n.text
  return n.children.map(textOf).join(n.tag === "span" || n.tag === "a" || n.tag === "b" || n.tag === "i" ? "" : " ")
}
export const text = (n) => textOf(n).replace(/\s+/g, " ").trim()

export function* walk(n) {
  yield n
  for (const c of n.children ?? []) yield* walk(c)
}
export const findAll = (n, pred) => [...walk(n)].filter((x) => isEl(x) && pred(x))
