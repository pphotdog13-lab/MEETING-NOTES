"use client";

import { useMemo, useState } from "react";

// 逐字稿裡的「說話者 1：」「說話者 2：」可以一次改成真名。

const LABEL = /^\[[\d:]+\] (?:⭐ )?(說話者 \d+)：/gm; // 重點標記 ⭐ 在說話者前面

export function speakerLabels(transcript: string): string[] {
  const found = new Set<string>();
  for (const m of transcript.matchAll(LABEL)) found.add(m[1]);
  return [...found].sort((a, b) => Number(a.split(" ")[1]) - Number(b.split(" ")[1]));
}

/** 把逐字稿中的說話者標籤換成名字（只換行首的標籤，不動內文）。 */
export function renameSpeakers(transcript: string, names: Record<string, string>): string {
  return transcript.replace(LABEL, (whole, label: string) => {
    const name = names[label]?.trim();
    return name ? whole.replace(`${label}：`, `${name}：`) : whole;
  });
}

interface Props {
  transcript: string;
  disabled: boolean;
  onApply: (next: string) => void;
}

export default function SpeakerNames({ transcript, disabled, onApply }: Props) {
  const labels = useMemo(() => speakerLabels(transcript), [transcript]);
  const [names, setNames] = useState<Record<string, string>>({});

  if (labels.length === 0) return null;

  // 每位說話者的第一句話，幫忙認人。
  const firstLine = (label: string) => {
    const line = transcript.split("\n").find((l) => l.includes(`] ${label}：`) || l.includes(`] ⭐ ${label}：`));
    return line ? line.replace(/^\[[\d:]+\] (?:⭐ )?[^：]+：/, "").slice(0, 40) : "";
  };

  const hasAny = labels.some((l) => names[l]?.trim());

  return (
    <div className="mb-3 rounded-lg border border-border bg-background p-3">
      <p className="mb-2 text-sm font-medium">說話者改名</p>
      <div className="space-y-2">
        {labels.map((label) => (
          <label key={label} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="w-16 shrink-0 text-muted">{label}</span>
            <input
              value={names[label] ?? ""}
              onChange={(e) => setNames((n) => ({ ...n, [label]: e.target.value }))}
              placeholder="輸入名字"
              disabled={disabled}
              className="w-32 rounded-md border border-border bg-surface px-2 py-1"
            />
            <span className="min-w-0 flex-1 truncate text-xs text-muted">「{firstLine(label)}…」</span>
          </label>
        ))}
      </div>
      <button
        onClick={() => {
          onApply(renameSpeakers(transcript, names));
          setNames({});
        }}
        disabled={disabled || !hasAny}
        className="mt-3 rounded-md border border-border px-3 py-1 text-sm disabled:opacity-40"
      >
        套用名字
      </button>
    </div>
  );
}
