// 會議產出（翻譯、心智圖）的顯示名稱，結果分頁和 homeserver 工作列表共用。

import { translationLabel } from "./translate-prompt";

export function outputLabel(o: { kind: string; variant: string }): string {
  if (o.kind === "mindmap") return "心智圖";
  if (o.kind === "original") return "校正前的逐字稿";
  if (o.kind === "translation") return `翻譯：${translationLabel(o.variant)}`;
  return o.kind;
}
