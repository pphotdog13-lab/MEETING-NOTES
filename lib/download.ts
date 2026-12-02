// 在瀏覽器觸發下載。連結一定要先放進頁面再點，Chrome 才會用我們指定的檔名
// （沒放進頁面時檔名會變成 "download"）；網址晚一點再釋放，避免下載還沒開始就被收回。

export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function saveText(text: string, filename: string, type = "text/plain") {
  saveBlob(new Blob([text], { type: `${type};charset=utf-8` }), filename);
}
