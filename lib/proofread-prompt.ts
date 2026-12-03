// 校正逐字稿的指示（homeserver 自動校正、或貼到 claude.ai 共用）。
// 語音辨識常把同音字聽錯（例如「簡體字」→「軍替字」），請 Claude 依上下文修正，但不改內容。

/** glossary：常用詞庫給 Claude 的說明（lib/glossary.ts 的 glossaryForClaude）。 */
export function buildProofreadPrompt(input: { transcript: string; notes?: string; glossary?: string }): string {
  return `下面是一段由語音辨識產生的會議逐字稿，裡面有不少聽錯的同音字、錯字和標點問題。請幫我校正。

規則：
- 只輸出校正後的逐字稿本身，不要前言、說明或修改清單，也不要用程式碼區塊包起來。
- 一行對一行：保留每一行開頭的 [時:分:秒] 時間戳、時間戳後面的 ⭐ 重點標記、以及說話者標籤（例如「說話者 1：」或人名加全形冒號），不要合併、拆開、刪除或新增行。
- 只修正語音辨識的錯誤：同音字、近音字、錯字、斷句與標點。依上下文判斷正確的詞，例如把「軍替字」改成「簡體字」。
- 不要改寫、潤飾、摘要或刪減內容，口語和贅字（嗯、那個）也保留；真的無法判斷的地方維持原樣。
- 使用繁體中文與全形標點；英文單字、專有名詞、數字維持原樣。
- 地名、機場、公司、航空公司、人名特別容易聽錯：發音相近、但不合常理的（例如「首途機場」「長榮航公司」），請改成正確的名稱。
${input.notes?.trim() ? `- 參考背景（與會者、主題、專有名詞）：${input.notes.trim()}\n` : ""}${
    input.glossary?.trim()
      ? `- 我的常用詞庫（發音相近時優先用這些寫法）：\n${input.glossary.trim().replace(/^/gm, "  ")}\n`
      : ""
  }
<transcript>
${input.transcript.trim()}
</transcript>`;
}
