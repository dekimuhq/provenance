// Name variants route 2 adds to every listed name, so the apps' matcher (dice on tokens / bigrams, plus
// "listed name wholly inside the buyer's name") screens the way it does against the FSF, which prints
// bare names and separate script names:
//   - parenthetical in a non-Latin script  "Issam ANBOUBA (أنبوبا)"      → "Issam ANBOUBA" + "أنبوبا"
//   - parenthetical spelling               "Alexander (Alexandr) BASTRYKIN" → "Alexander BASTRYKIN", "Alexandr BASTRYKIN"
//   - slash alternates                     "Stroytransgaz/Стройтрансгаз"   → each side (scripts differ, or both sides 2+ words)
//   - patronymic (persons only)            "Leanid Viachaslavavich ZHURAUSKI" → "Leanid ZHURAUSKI" (the FSF often prints it without)
//   - leading legal form (entities)        "PUBLIC JOINT STOCK COMPANY ‘ZAVOD TULA’" → "ZAVOD TULA"
//   - rank / honorific (persons only)      "Brigadier General Husam SUKKAR" → "Husam SUKKAR"
// Every variant is spelled out in the OJ text it comes from; nothing is invented. The originals stay.
const LATIN = /\p{Script=Latin}/u
const TITLE =
  /^(?:(?:IRGC|Iranian|Syrian|Retired|Ret\.?|Former)\s+)*(?:(?:Lt\.?|Lieutenant|Maj\.?|Major|Brig\.?|Brigadier|Colonel|Col\.?|Captain|Capt\.?|Commander|Rear|Vice|Admiral|Air|Marshal|Sheikh|Shaykh|Sheik|Sayyid|Seyyed|Engineer|Eng\.?|Dr\.?|Prof\.?|Professor|Mr\.?|Mrs\.?|Ms\.?|Hajj|Haji|General|Gen\.?)(?=[\s.-])[\s.-]*)+/i
// Rank only, honorifics kept: "IRGC Brigadier-General Seyyed Mahdi FARAHI" → "Seyyed Mahdi FARAHI" (the FSF prints it that way).
const RANK =
  /^(?:(?:IRGC|Iranian|Syrian|Retired|Ret\.?|Former)\s+)*(?:(?:Lt\.?|Lieutenant|Maj\.?|Major|Brig\.?|Brigadier|Colonel|Col\.?|Captain|Capt\.?|Commander|Rear|Vice|Admiral|Air|Marshal|General|Gen\.?)(?=[\s.-])[\s.-]*)+/i
const PAREN = /\(([^()]*)\)/g
// Slavic patronymics: Latin (-ovich, -evich, -avich, -ovna, -evna, -ivna …) and Cyrillic (-ович, -евич, -ьич, -овна, -евна, -ична …).
const PATRONYMIC = /^(?:\p{L}{2,}(?:[aoeiy]?vich|ovych|evych|[aoeiy]?vna|ych)|\p{L}{2,}(?:ович|евич|ьич|овна|евна|ична|ьевна|ьевич|ывна))$/iu
const LEGAL_FORM = /^(?:(?:public|open|closed|private)\s+)?(?:joint[- ]stock company|limited liability company|company)\s+|^(?:pjsc|ojsc|cjsc|jsc|llc|ooo|oao|zao|pao)\s+|^(?:(?:публичное|открытое|закрытое)\s+)?(?:акционерное общество|общество с ограниченной ответственностью)\s+|^(?:пао|оао|зао|ооо|ао)\s+/iu
const QUOTES = /^[\s‘’'"“”«»]+|[\s‘’'"“”«»]+$/g

// An alias list printed as one string: "HESA, HESA Trade Center, HTC, IAMCO" (the FSF prints each as its own name).
// Only multi-word pieces and (entities) bare acronyms are kept: a one-word piece is a given name, a surname variant, a
// place or a legal form ("Ali", "Ayyoub", "Tripoli", "LLC"), and the FSF does not list those as names of their own.
// Persons: "SURNAME, Given" is one name, so two pieces split only when both are 2+ words and the second is not a rank
// ("AL KUNI, Colonel Amid Husain"). An address in the string ("… Address: 30 Mira Street, Cherepovets") never splits.
// Pieces are cleaned of trailing unbalanced ")" and dashes ("(b)" enumerators are already gone: PAREN blanked them); "née …" / "born …" notes are dropped.
const ACRONYM = /^[\p{Lu}][\p{Lu}\p{N}-]{1,7}$/u
// Legal-form words and place names that look like acronyms are not names; nor are multi-word legal forms or branch labels.
const GENERIC = /^(?:LLC|LLP|LP|JSC|PJSC|OJSC|CJSC|PAO|OAO|ZAO|OOO|AO|ООО|ПАО|ОАО|ЗАО|АО|LTD|INC|PLC|SA|SAU|SARL|SRL|SPA|SAS|GMBH|AG|NV|BV|AB|OY|KG|FZE|FZC|FZCO|DMCC|LIMITED|UAE|USA|UK|EU|PRC|DPRK|HK)$/iu
const GENERIC_PHRASE = /^(?:(?:public|private|closed|open|limited)\s+)*(?:joint[- ]stock\s+company|limited\s+liability\s+company|limited\s+company|company|limited|corporation)$|^(?:branch|office)\b|\b(?:branch|office)$/i
// A piece that starts in lower case is the tail of a longer name, unless it is a name particle.
const LOWER_START = /^\p{Ll}(?<!^(?=(?:al|el|ul|bin|ibn|abu|de|van|von)[\s-]).)/u
const NOTE = /^(?:née|nee|born|a\.?k\.?a\.?|f\.?k\.?a\.?|alias)\b/i
function aliasList(base, person) {
  const pieces = base
    .split(/,\s*/)
    .map((a) => {
      let x = a.replace(/[\s–-]+$/, "").trim()
      while (x.endsWith(")") && (x.match(/\)/g) ?? []).length > (x.match(/\(/g) ?? []).length) x = x.slice(0, -1).trim()
      return x
    })
    .filter((x) => x.length > 1 && /\p{L}/u.test(x))
  if (pieces.length < 2 || /\bAddress\b/i.test(base)) return []
  const words = (x) => x.split(/\s+/).length
  // "AL KUNI, Amid Husain", "DAGALO, Al-Goney Hamdan": an all-capitals first piece is a surname, the rest its given names.
  if (person && !/\p{Ll}/u.test(pieces[0])) return []
  if (person && pieces.length === 2 && !(pieces.every((x) => words(x) >= 2) && !TITLE.test(pieces[1]))) return []
  const open = (x) => {
    let d = 0
    for (const c of x) if ((d += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) return true
    return d !== 0
  }
  return pieces.filter((x) => !NOTE.test(x) && !GENERIC_PHRASE.test(x) && !open(x) && !LOWER_START.test(x) && !/\d{4}/.test(x) && (words(x) >= 2 || (!person && ACRONYM.test(x) && !GENERIC.test(x))))
}

/**
 * @param {string[]} names @param {{person?: boolean, derived?: Map<string,string>}} opts @returns {string[]} originals first, then variants
 * `derived` (out-param): name → the listed name whose alias list it was split out of. Only pieces of an alias list printed as one
 * string are tagged (the FSF prints each as its own name; the OJ does not), so the sale record can say the match is a split piece.
 */
export function expandNames(names, { person = false, derived = null } = {}) {
  const out = new Set(names)
  for (const n of names) {
    let base = n
    const scripts = []
    const spellings = []
    base = base.replace(PAREN, (m, inner) => {
      const t = inner.trim()
      if (!t) return " "
      if (!LATIN.test(t)) scripts.push(t)
      else if (!/\s/.test(t) && t.length > 1) spellings.push([m, t])
      return " "
    })
    base = base.replace(/\s+/g, " ").trim()
    if (base !== n && base.length > 1) out.add(base)
    for (const s of scripts) out.add(s)
    for (const [m, t] of spellings) {
      // The spelling stands in for the word before it: "Alexander (Alexandr) BASTRYKIN" → "Alexandr BASTRYKIN".
      const at = n.indexOf(m)
      const before = n.slice(0, at).trimEnd()
      if (!before) continue
      const swapped = (before.slice(0, before.lastIndexOf(" ") + 1) + t + n.slice(at + m.length)).replace(PAREN, " ").replace(/\s+/g, " ").trim()
      if (swapped.length > 1) out.add(swapped)
    }
    // Latin and non-Latin tokens in one name ("Wasim AL-ASSAD وسيم الأسد") → each script on its own; "A B, C D, E F" (three or more) → separate names.
    const toks = base.split(/\s+/)
    const lat = toks.filter((t) => LATIN.test(t))
    const oth = toks.filter((t) => !LATIN.test(t) && /\p{L}/u.test(t))
    if (lat.length && oth.length) {
      out.add(lat.join(" "))
      out.add(oth.join(" "))
    }
    // "A/B": one slash, no spaces around it. "Myanmar/Burma" (two single words, one script) stays whole: a bare word is too generic to screen on.
    const sl = n.split("/")
    if (sl.length === 2 && sl.every((x) => x.trim() && !/\s$|^\s/.test(x))) {
      const words = (x) => x.replace(PAREN, " ").trim().split(/\s+/).length
      if (LATIN.test(sl[0]) !== LATIN.test(sl[1]) || (words(sl[0]) >= 2 && words(sl[1]) >= 2))
        for (const x of sl) {
          out.add(x.trim())
          const bare = x.replace(PAREN, " ").replace(/\s+/g, " ").trim()
          if (bare.length > 1) out.add(bare)
        }
    }
    for (const a of aliasList(base, person)) {
      if (derived && !out.has(a)) derived.set(a, n)
      out.add(a)
    }
    if (person) {
      const t3 = base.split(/\s+/)
      if (t3.length >= 3) {
        const mid = t3.slice(1, -1).findIndex((x) => PATRONYMIC.test(x))
        if (mid >= 0) out.add([...t3.slice(0, mid + 1), ...t3.slice(mid + 2)].join(" "))
      }
    } else {
      const bare = base.replace(LEGAL_FORM, "").replace(QUOTES, "").trim()
      if (bare !== base && bare.length > 1) out.add(bare)
    }
    if (person) {
      for (const v of [n, base]) {
        const stripped = v.replace(TITLE, "").trim()
        if (stripped && stripped !== v && /\p{L}{2}/u.test(stripped)) out.add(stripped)
        const unranked = v.replace(RANK, "").trim()
        if (unranked && unranked !== v && unranked !== stripped && /\p{L}{2}/u.test(unranked)) out.add(unranked)
        // "AL KUNI, Colonel Amid Husain" → "Amid Husain AL KUNI"
        const sw = v.split(/,\s+/)
        if (sw.length === 2 && /\p{L}{2}/u.test(sw[1])) out.add(`${sw[1].replace(TITLE, "").trim()} ${sw[0]}`.trim())
      }
    }
  }
  return [...out]
}

// A "name" that is not a name: a stopword, title, enumerator, legal form or single character the parser took for an alias
// ("a.k.a.", "born", "alt", "initials", "III (third)", "Dr", "Ltd", "OOO", "AO", "C"). The apps' matcher would refuse a buyer called
// exactly that. Short real acronyms (NPA, LJ, IIB) and Cyrillic acronyms stay; so does any name with one non-stopword token.
const LOOKALIKE = { а: "a", с: "c", е: "e", о: "o", р: "p", х: "x", у: "y", і: "i", к: "k", м: "m", т: "t", в: "b", н: "h" }
const JUNK_TOKENS = new Set(
  ("and or the of for a an to in by aka alt dr mr mrs ms sr jr ii iii iv third second first initials initial born nee name names alias " +
    "also known as formerly fka nka ltd llc jsc ooo oao zao ao pao pjsc ojsc cjsc co inc sa ag gmbh sl srl bv nv oy ab plc llp lp sas sarl kg ohg slu ltda пao зao " +
    // Labels the Journal prints next to a name: "(Farsi spelling)", "(spelling in Burmese)", "Russian: …" (N7, 26 Dec: "spelling", "Russian:" and
    // "Ukrainian:" were in the live supplement as names). A name made only of these is a label.
    "spelling script russian ukrainian belarusian farsi persian korean chinese arabic cyrillic burmese hebrew greek georgian armenian hindi urdu pashto serbian japanese khmer").split(" "),
)
// Russian legal-form words (the Latin lookalike "Aкционерное общество" is what the Journal prints in places): the same test, lookalikes folded.
for (const w of "акционерное общество ограниченной ответственностью публичное открытое закрытое".split(" ")) JUNK_TOKENS.add([...w].map((c) => LOOKALIKE[c] ?? c).join(""))
export function isJunkName(name) {
  const toks = name
    .replace(/\p{Cf}/gu, "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\./g, "") // a.k.a. -> aka, like the matcher
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map((t) => [...t].map((c) => LOOKALIKE[c] ?? c).join(""))
  if (!toks.length) return true
  if (toks.join("").length === 1) return true
  if (toks.join(" ") === "text of image") return true // the Journal's stand-in for a name it printed as a picture (46 entries 26-12)
  return toks.every((t) => JUNK_TOKENS.has(t))
}
