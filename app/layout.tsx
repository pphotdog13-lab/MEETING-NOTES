import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  appleWebApp: { capable: true, title: "會議紀錄", statusBarStyle: "default" },
  title: "會議紀錄",
  description: "錄音轉逐字稿，自動產生會議紀錄",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="zh-Hant" className="h-full antialiased">
      <body className="min-h-full">{children}</body>
    </html>
  );
}
