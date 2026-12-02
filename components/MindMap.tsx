"use client";

import { useEffect, useRef, useState } from "react";

// 用 markmap 把 Markdown 大綱畫成心智圖：可拖曳、縮放，點節點可展開／收合。
// 只在瀏覽器載入（markmap 依賴 DOM），而且用不含外掛的版本，避免打包數學公式等用不到的套件。

interface Props {
  markdown: string;
  fileBaseName: string;
}

export default function MindMap({ markdown, fileBaseName }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const mmRef = useRef<{ fit: () => Promise<void>; destroy: () => void } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [{ Transformer }, { Markmap }] = await Promise.all([
          import("markmap-lib/no-plugins"),
          import("markmap-view"),
        ]);
        if (cancelled || !svgRef.current) return;
        const { root } = new Transformer([]).transform(markdown);
        mmRef.current?.destroy();
        svgRef.current.innerHTML = "";
        const mm = Markmap.create(svgRef.current, { autoFit: true, duration: 300, maxWidth: 260 }, root);
        mmRef.current = mm;
        setError("");
      } catch (err) {
        if (!cancelled) setError(`心智圖畫不出來：${(err as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [markdown]);

  useEffect(() => () => mmRef.current?.destroy(), []);

  function downloadSvg() {
    const svg = svgRef.current;
    if (!svg) return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const { width, height } = svg.getBoundingClientRect();
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(Math.round(width)));
    clone.setAttribute("height", String(Math.round(height)));
    // 下載的圖用白底黑字，在任何看圖軟體都看得清楚。
    clone.setAttribute("style", "background:#ffffff;color:#1c1c1a;--markmap-text-color:#1c1c1a");
    const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileBaseName}-心智圖.svg`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap justify-end gap-2">
        <button onClick={() => void mmRef.current?.fit()} className="rounded-md border border-border px-3 py-1 text-sm">
          置中
        </button>
        <button onClick={downloadSvg} className="rounded-md border border-border px-3 py-1 text-sm">
          下載圖片（SVG）
        </button>
      </div>
      {error && <p className="mb-2 text-sm text-danger">{error}</p>}
      <svg
        ref={svgRef}
        className="markmap h-[32rem] w-full rounded-md border border-border bg-background"
        style={{ color: "var(--foreground)", ["--markmap-text-color" as string]: "var(--foreground)" }}
        aria-label="心智圖"
      />
      <p className="mt-2 text-xs text-muted">可以拖曳、用滾輪或雙指縮放；點節點旁的圓點可以展開／收合。</p>
    </div>
  );
}
