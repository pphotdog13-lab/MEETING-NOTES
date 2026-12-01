import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

const nextConfig: NextConfig = {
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
