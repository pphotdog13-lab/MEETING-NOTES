import type { MetadataRoute } from "next";

// 讓手機 / iPad 可以「加入主畫面」，開起來像 App（沒有瀏覽器網址列）。
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "會議紀錄",
    short_name: "會議紀錄",
    description: "錄音轉逐字稿，整理成會議紀錄",
    start_url: "/",
    display: "standalone",
    background_color: "#f7f7f5",
    theme_color: "#2f5d50",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
