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

/** @param {string[]} names @param {{person?: boolean}} opts @returns {string[]} originals first, then variants */
export function expandNames(names, { person = false } = {}) {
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
    const alts = base.split(/,\s+/)
    if (alts.length > 2 && alts.every((a) => a.trim().split(/\s+/).length >= 2)) for (const a of alts) out.add(a.trim())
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
