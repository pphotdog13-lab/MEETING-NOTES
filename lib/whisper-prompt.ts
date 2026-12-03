// Whisper 的提示詞（Workers AI 和 homeserver 的本機 Whisper 共用）。
// Whisper 預設常輸出簡體字；用繁體中文、中英夾雜的提示把它導向正確的寫法。

export const WHISPER_BASE_PROMPT =
  "以下是一段會議錄音的逐字稿，使用繁體中文，中英夾雜，英文專有名詞保留英文。例如：我們這週要 review 一下 Q3 的 budget，deadline 是下週五。";

/** vocab：使用者在「補充說明」寫的人名、地名、專有名詞；context：上一段的結尾。 */
export function whisperPrompt(vocab: string, context = ""): string {
  const v = vocab.replace(/\s+/g, " ").trim().slice(0, 160);
  return [WHISPER_BASE_PROMPT, v && `這次會提到：${v}。`, context.slice(-150)].filter(Boolean).join("\n");
}
