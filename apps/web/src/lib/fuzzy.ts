/** Loose text matching for item names typed in Arabic or English (typos, spacing, hamza forms). */

export function normalize(s: string) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "") // Arabic diacritics and tatweel
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const grams = (s: string) => {
  const t = ` ${s} `;
  const out = new Set<string>();
  for (let i = 0; i < t.length - 2; i++) out.add(t.slice(i, i + 3));
  return out;
};

/** Common Arabic words for building materials and brands, matched to the catalogue's English names. */
const SYNONYMS: Record<string, string> = {
  اسمنت: "cement", حديد: "steel rebar", تسليح: "rebar", رمل: "sand", بلك: "block", بلوك: "block", طوب: "brick",
  سلك: "wire", رباط: "wire", بلاط: "tiles", جبس: "gypsum", ابيض: "white", احمر: "red", مقاوم: "src", عادي: "opc",
  يمامه: "yamama", رياض: "riyadh", الرياض: "riyadh", شرقيه: "eastern", الشرقيه: "eastern", ينبع: "yanbu",
  راجحي: "rajhi", الراجحي: "rajhi", سابك: "sabic hadeed", وطني: "watani", الوطني: "watani", اتفاق: "itfaq", الاتفاق: "itfaq",
  ملم: "mm", مم: "mm", كيس: "bag", طن: "ton",
};

/** The typed words with their English catalogue names added. */
const expand = (s: string) =>
  normalize(s)
    .split(" ")
    .map((w) => SYNONYMS[w] ?? SYNONYMS[w.replace(/^ال/, "")] ?? w)
    .join(" ");

/** 0..1: how much `text` looks like what was typed (whole words count most, then shared letters). */
export function similarity(typed: string, text: string) {
  return Math.max(score(normalize(typed), text), score(expand(typed), text));
}

function score(a: string, text: string) {
  const b = normalize(text);
  if (!a || !b) return 0;
  if (b.includes(a)) return 1;
  const words = a.split(" ");
  const bWords = new Set(b.split(" "));
  const wordScore = words.filter((w) => bWords.has(w) || [...bWords].some((x) => x.startsWith(w) && w.length >= 3)).length / words.length;
  const ga = grams(a);
  const gb = grams(b);
  let common = 0;
  for (const g of ga) if (gb.has(g)) common++;
  const gramScore = common / ga.size;
  return Math.max(wordScore, gramScore);
}
