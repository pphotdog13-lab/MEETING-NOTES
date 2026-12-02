import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
  // 頁面 HTML 不要讓瀏覽器快取：網站重新部署後舊的 HTML 會去要已經不存在的程式檔
  // （Failed to load chunk）。_next/static 底下帶雜湊值的檔案不受影響，照樣長期快取。
  async headers() {
    return [
      { source: "/", headers: [{ key: "Cache-Control", value: "no-cache, must-revalidate" }] },
      { source: "/share/:token*", headers: [{ key: "Cache-Control", value: "no-cache, must-revalidate" }] },
    ];
  },
  turbopack: {
    resolveAlias: {
      "@eshaz/web-worker": "./lib/web-worker-shim.js",
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

// 只在 `next dev` 時接上 Cloudflare 的 bindings（Workers AI 需要登入 Cloudflare）；
// 建置時不需要，而且在沒有 Cloudflare 登入的環境會失敗。
if (process.env.NODE_ENV === "development") {
  initOpenNextCloudflareForDev();
}
