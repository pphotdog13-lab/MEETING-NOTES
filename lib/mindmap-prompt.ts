// 心智圖的指示（貼到 claude.ai 用；homeserver 自動產生也共用）。
// Claude 輸出 Markdown 大綱，網頁用 markmap 畫成可縮放、可展開收合的心智圖（components/MindMap.tsx）。

export function buildMindmapPrompt(input: { title: string; transcript: string; minutes: string }): string {
  const useMinutes = input.minutes.trim().length > 0;
  return `請把下面的${useMinutes ? "會議紀錄" : "會議逐字稿"}整理成一張心智圖的大綱。

規則：
- 只輸出 Markdown 大綱本身，不要前言、說明，也不要用程式碼區塊包起來。
- 第一行是 "# 中心主題"（簡短的會議主題${input.title ? `，可參考「${input.title}」` : ""}）。
- 第二層用 "## "，是 4～7 個主要分支，依內容自然分類（例如：議題、決議、待辦、風險、下一步）。
- 第三層用 "### "，再往下用 "- " 條列，最多到第四層。
- 每個節點都是精簡的關鍵字或短句（15 字以內），不要寫成長段落。
- 保留重要的數字、日期、人名、金額；逐字稿有 ⭐ 標記的重點一定要出現在圖上。
- 使用繁體中文，英文專有名詞維持原文。

<source>
${(useMinutes ? input.minutes : input.transcript).trim()}
</source>`;
}
