// 翻譯的指示（貼到 claude.ai 用；之後 homeserver 自動翻譯也共用）。

export const TRANSLATE_LANGUAGES = [
  { code: "en", label: "English", name: "英文（English）" },
  { code: "zh", label: "繁體中文", name: "繁體中文（台灣用語）" },
  { code: "ko", label: "한국어", name: "韓文（한국어）" },
  { code: "ja", label: "日本語", name: "日文（日本語）" },
] as const;
export type TranslateLanguage = (typeof TRANSLATE_LANGUAGES)[number]["code"];

export const TRANSLATE_SOURCES = [
  { code: "transcript", label: "逐字稿" },
  { code: "minutes", label: "會議紀錄" },
] as const;
export type TranslateSource = (typeof TRANSLATE_SOURCES)[number]["code"];

/** 翻譯在資料庫裡的 variant，例如 "en:transcript"。 */
export function translationVariant(lang: TranslateLanguage, source: TranslateSource): string {
  return `${lang}:${source}`;
}

export function parseTranslationVariant(variant: string): { lang: TranslateLanguage; source: TranslateSource } | null {
  const [lang, source] = variant.split(":");
  const l = TRANSLATE_LANGUAGES.find((x) => x.code === lang);
  const s = TRANSLATE_SOURCES.find((x) => x.code === source);
  return l && s ? { lang: l.code, source: s.code } : null;
}

export function translationLabel(variant: string): string {
  const v = parseTranslationVariant(variant);
  if (!v) return variant;
  const lang = TRANSLATE_LANGUAGES.find((x) => x.code === v.lang)!.label;
  const source = TRANSLATE_SOURCES.find((x) => x.code === v.source)!.label;
  return `${lang}・${source}`;
}

export function buildTranslatePrompt(input: {
  lang: TranslateLanguage;
  source: TranslateSource;
  text: string;
}): string {
  const lang = TRANSLATE_LANGUAGES.find((x) => x.code === input.lang)!.name;
  const sourceRules =
    input.source === "transcript"
      ? `- 這是語音辨識產生的會議逐字稿，每行開頭是 [時:分:秒] 時間戳，可能接著說話者（例如「說話者 1：」或人名加全形冒號）。
- 一行對一行翻譯，保留每行的時間戳，以及時間戳後面的重點標記 ⭐，不要合併、拆開或刪減行。
- 「說話者 N」翻成目標語言的對應說法（例如英文 Speaker N:、日文 話者N：、韓文 화자 N:）；人名維持原樣。`
      : `- 這是 Markdown 格式的會議紀錄。保留所有 Markdown 結構（標題、條列、表格、粗體），只翻譯文字。
- 時間戳（例如 12:34）和日期照抄。`;

  return `請把下面的${input.source === "transcript" ? "會議逐字稿" : "會議紀錄"}翻譯成${lang}。

規則：
- 只輸出翻譯結果本身，不要前言、說明，也不要附上原文。
${sourceRules}
- 公司名、產品名、專有名詞、縮寫保留原文；原文本來就是${lang}的部分照抄。
- 語音辨識可能有錯字或同音字，請依上下文翻出正確的意思；真的無法判斷的地方，用目標語言標註「聽不清楚」。
- 用自然、符合商務場合的說法，不要逐字硬翻。

<source>
${input.text.trim()}
</source>`;
}
