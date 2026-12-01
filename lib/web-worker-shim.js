// opus-decoder 透過 @eshaz/web-worker 取得 Worker；那個套件的預設入口是 Node.js 版，
// Next 打包時解析不了。我們只在瀏覽器用（而且只用不開 Worker 的 OpusDecoder），
// 所以直接改指向瀏覽器內建的 Worker。
module.exports = globalThis.Worker;
