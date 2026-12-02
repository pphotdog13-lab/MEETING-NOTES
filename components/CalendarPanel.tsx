"use client";

import { useMemo, useState } from "react";
import { buildIcs, extractCalendarItems, googleCalendarUrl, summaryText, type EventInput } from "@/lib/calendar";

// 會議紀錄底下的「加到 Google 日曆」：這場會議、下次會議、每一項待辦。
// 用 Google 日曆的「新增活動」連結，不需要授權，打開後自己按儲存。

interface Props {
  minutes: string;
  meetingTitle: string;
  meetingDate: string;
  fileBaseName: string;
}

export default function CalendarPanel({ minutes, meetingTitle, meetingDate, fileBaseName }: Props) {
  const items = useMemo(() => extractCalendarItems(minutes), [minutes]);
  // 沒有期限的待辦，可以自己選日期。
  const [picked, setPicked] = useState<Record<number, string>>({});
  const summary = useMemo(() => summaryText(minutes), [minutes]);

  const events: { label: string; sub: string; event: EventInput | null; index: number | null }[] = [
    {
      label: `會議：${meetingTitle || "（未命名）"}`,
      sub: meetingDate,
      event: /^\d{4}-\d{2}-\d{2}$/.test(meetingDate)
        ? { title: `會議：${meetingTitle || "未命名"}`, date: meetingDate, details: summary }
        : null,
      index: null,
    },
    ...items.map((it, i) => {
      const date = it.date ?? picked[i] ?? null;
      const title = it.kind === "todo" ? `【待辦】${it.title}${it.owner && it.owner !== "未指定" ? `（${it.owner}）` : ""}` : it.title;
      return {
        label: title,
        sub: it.kind === "todo" ? `期限：${it.rawWhen || "未指定"}` : it.rawWhen,
        event: date
          ? { title, date, time: it.time, details: `來自會議「${meetingTitle || "未命名"}」（${meetingDate}）` }
          : null,
        index: it.date ? null : i,
      };
    }),
  ];

  const ready = events.filter((e) => e.event).map((e) => e.event!);

  function downloadIcs() {
    const url = URL.createObjectURL(new Blob([buildIcs(ready)], { type: "text/calendar;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileBaseName}-行事曆.ics`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="mt-6 rounded-lg border border-border p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">📅 加到 Google 日曆</h3>
        {ready.length > 1 && (
          <button onClick={downloadIcs} className="rounded-md border border-border px-3 py-1 text-sm" title="一次匯入全部（Google 日曆：設定 → 匯入）">
            全部下載 .ics
          </button>
        )}
      </div>
      <ul className="space-y-2 text-sm">
        {events.map((e, i) => (
          <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1">
              <span className="block break-words">{e.label}</span>
              <span className="text-xs text-muted">{e.sub}</span>
            </span>
            {e.index !== null && (
              <input
                type="date"
                value={picked[e.index] ?? ""}
                onChange={(ev) => setPicked((p) => ({ ...p, [e.index!]: ev.target.value }))}
                aria-label="選擇日期"
                className="rounded-md border border-border bg-background px-2 py-1 text-xs"
              />
            )}
            {e.event ? (
              <a
                href={googleCalendarUrl(e.event)}
                target="_blank"
                rel="noreferrer"
                className="rounded-md border border-accent px-3 py-1 text-accent"
              >
                ＋ 加入
              </a>
            ) : (
              <span className="text-xs text-muted">{e.index !== null ? "先選日期" : "沒有日期"}</span>
            )}
          </li>
        ))}
      </ul>
      {items.length === 0 && (
        <p className="mt-2 text-xs text-muted">這份紀錄裡沒有找到有日期的待辦或下次會議。</p>
      )}
    </div>
  );
}
