"use client";

import { useState } from "react";
import { countStars, isStarred, STAR, toggleStar } from "@/lib/highlights";

// 逐字稿：「編輯」模式改錯字；「⭐ 標記重點」模式點一下就把那一行標成重點（或取消）。

interface Props {
  transcript: string;
  readOnly: boolean;
  onChange: (next: string) => void;
}

export default function TranscriptEditor({ transcript, readOnly, onChange }: Props) {
  const [mode, setMode] = useState<"edit" | "mark">("edit");
  const [onlyStars, setOnlyStars] = useState(false);
  const lines = transcript.split("\n");
  const stars = countStars(transcript);

  function toggle(i: number) {
    const next = [...lines];
    next[i] = toggleStar(next[i]);
    onChange(next.join("\n"));
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border p-0.5 text-sm" role="tablist">
          {(
            [
              ["edit", "✏️ 編輯"],
              ["mark", `${STAR} 標記重點${stars ? `（${stars}）` : ""}`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              role="tab"
              aria-selected={mode === value}
              onClick={() => setMode(value)}
              className={`rounded-md px-3 py-1 ${mode === value ? "bg-accent text-accent-fg" : "text-muted"}`}
            >
              {label}
            </button>
          ))}
        </div>
        {mode === "mark" && (
          <label className="flex items-center gap-1.5 text-sm text-muted">
            <input type="checkbox" checked={onlyStars} onChange={(e) => setOnlyStars(e.target.checked)} />
            只看重點
          </label>
        )}
      </div>

      {mode === "edit" ? (
        <>
          <p className="mb-2 text-xs text-muted">可以直接修改錯字，會自動存檔；改完再交給 Claude 整理。</p>
          <textarea
            value={transcript}
            onChange={(e) => onChange(e.target.value)}
            readOnly={readOnly}
            rows={12}
            className="w-full rounded-md border border-border bg-background p-3 font-mono text-sm leading-relaxed"
          />
        </>
      ) : (
        <>
          <p className="mb-2 text-xs text-muted">
            點左邊的星號標記重點；Claude 整理會議紀錄時會特別列出這些重點。
          </p>
          <ul className="max-h-[32rem] overflow-y-auto rounded-md border border-border bg-background text-sm">
            {lines.map((line, i) => {
              if (!line.trim()) return null;
              const starred = isStarred(line);
              if (onlyStars && !starred) return null;
              return (
                <li key={i} className={`flex gap-2 border-b border-border px-2 py-1.5 last:border-0 ${starred ? "bg-surface" : ""}`}>
                  <button
                    onClick={() => toggle(i)}
                    disabled={readOnly}
                    aria-label={starred ? "取消重點" : "標記為重點"}
                    aria-pressed={starred}
                    className={`shrink-0 text-base leading-6 ${starred ? "" : "opacity-25 grayscale hover:opacity-70"}`}
                  >
                    {STAR}
                  </button>
                  <span className="font-mono leading-6 break-words whitespace-pre-wrap">
                    {starred ? line.replace(`${STAR} `, "") : line}
                  </span>
                </li>
              );
            })}
            {onlyStars && stars === 0 && <li className="px-3 py-4 text-muted">還沒有標記任何重點。</li>}
          </ul>
        </>
      )}
    </div>
  );
}
