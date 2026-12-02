// 列印／存成 PDF：開一個只有會議紀錄、排版乾淨的新分頁，自動叫出列印視窗
// （選「另存為 PDF」就是 PDF；手機上用「分享 → 列印」）。

const PRINT_CSS = `
  @page { size: A4; margin: 18mm 16mm; }
  body { font-family: system-ui, -apple-system, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans TC", sans-serif;
         color: #1c1c1a; background: #fff; margin: 0; padding: 24px; font-size: 11pt; line-height: 1.7; }
  h1 { font-size: 20pt; margin: 0 0 12px; }
  h2 { font-size: 13pt; margin: 20px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #ddd; }
  h3 { font-size: 11.5pt; margin: 14px 0 4px; }
  p { margin: 6px 0; }
  ul, ol { margin: 4px 0 10px; padding-left: 22px; }
  table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 10pt; page-break-inside: avoid; }
  th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: left; vertical-align: top; }
  th { background: #f2f2f2; }
  h2, h3 { page-break-after: avoid; }
  .meta { color: #6b6b66; font-size: 9pt; margin-bottom: 16px; }
`;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** 要在點擊事件裡直接呼叫（瀏覽器才不會擋掉新分頁）。 */
export function openPrintView(title: string, bodyHtml: string, meta: string): boolean {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.open();
  w.document.write(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head>
<body><div class="meta">${escapeHtml(meta)}</div>${bodyHtml}
<script>window.addEventListener("load", function () { setTimeout(function () { window.print(); }, 300); });</script>
</body></html>`);
  w.document.close();
  return true;
}
