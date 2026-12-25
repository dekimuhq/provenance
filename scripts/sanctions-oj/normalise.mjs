// Copy of `normaliseName` from @dekimuhq/sanctions (dekimu-packages/packages/sanctions/src/screen.ts: LEGAL_FORMS, HOMOGLYPHS,
// foldHomoglyphs, normaliseName). The supplement's `h8` row-id hash and its 3-character minimum must match what the apps compute,
// so keep this byte-for-byte equivalent to the package; change it only when the package changes.
const LEGAL_FORMS = new Set([
  "ltd", "limited", "llc", "inc", "incorporated", "corp", "corporation", "co",
  "company", "gmbh", "ag", "sa", "sl", "srl", "spa", "bv", "nv", "oy", "ab",
  "as", "pty", "plc", "llp", "lp", "ooo", "jsc", "ojsc", "pjsc", "fze", "fzc",
  "sas", "sarl", "kg", "ohg", "slu", "ltda", "eirl", "oao", "zao", "pao",
  "holding", "holdings", "group", "international", "intl", "trading",
  "industries", "industry", "enterprise", "enterprises", "global", "worldwide",
])

// Cyrillic letters that look like Latin ones (lowercase).
const HOMOGLYPHS = {
  "\u0430": "a", "\u0441": "c", "\u0435": "e", "\u043E": "o", "\u0440": "p",
  "\u0445": "x", "\u0443": "y", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u043A": "k", "\u043C": "m", "\u0442": "t", "\u0432": "b", "\u043D": "h",
}

// Fold look-alike letters in a mixed-script token; keep the result only when it is fully Latin.
function foldHomoglyphs(token) {
  if (!/[a-z]/.test(token)) return token
  const folded = [...token].map((c) => HOMOGLYPHS[c] ?? c).join("")
  return /^[a-z0-9]+$/.test(folded) ? folded : token
}

/** Lowercase, strip format characters and accents, drop punctuation and legal-form words, sort the tokens. */
export function normaliseName(name) {
  const tokens = name
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\./g, "") // s.l. -> sl, l.l.c. -> llc
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean)
    .map(foldHomoglyphs)
  const core = tokens.filter((t) => !LEGAL_FORMS.has(t))
  return (core.length ? core : tokens).sort().join(" ")
}
