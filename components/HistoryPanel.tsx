"use client";

import { useEffect, useState } from "react";
import { formatTimestamp } from "@/lib/audio-prep";
import { meetingsApi, type MeetingSummary } from "@/lib/client-api";

interface Props {
  passcode: string;
  currentId: string | null;
  /** 每次有儲存就 +1，讓列表重新整理。 */
  refreshKey: number;
  onOpen: (id: string) => void;
  onDeleted: (id: string) => void;
  onNew: () => void;
}

export default function HistoryPanel({ passcode, currentId, refreshKey, onOpen, onDeleted, onNew }: Props) {
  const [query, setQuery] = useState("");
  const [meetings, setMeetings] = useState<MeetingSummary[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!passcode) return;
    let cancelled = false;
    const timer = setTimeout(
      async () => {
        setLoading(true);
        try {
          const list = await meetingsApi.list(passcode, query);
          if (!cancelled) {
            setMeetings(list);
            setError("");
          }
        } catch (err) {
          if (!cancelled) setError((err as Error).message);
        } finally {
          if (!cancelled) setLoading(false);
        }
      },
      query ? 300 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [passcode, query, refreshKey]);

  async function remove(m: MeetingSummary) {
    if (!confirm(`確定刪除「${m.title || m.file_name || "未命名會議"}」？刪除後無法復原。`)) return;
    try {
      await meetingsApi.remove(passcode, m.id);
      setMeetings((list) => list.filter((x) => x.id !== m.id));
      onDeleted(m.id);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="font-semibold">歷史紀錄</h2>
        <button onClick={onNew} className="rounded-md border border-border px-3 py-1 text-sm">
          ＋ 新會議
        </button>
      </div>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="搜尋標題、逐字稿、紀錄內容"
        className="mb-3 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
      />
      {!passcode && <p className="text-sm text-muted">輸入通行碼後顯示歷史紀錄。</p>}
      {error && <p className="text-sm text-danger">{error}</p>}
      {passcode && !error && meetings.length === 0 && !loading && (
        <p className="text-sm text-muted">{query ? "找不到符合的紀錄。" : "還沒有紀錄。轉完逐字稿會自動存在這裡。"}</p>
      )}
      <ul className="max-h-[70vh] space-y-1 overflow-y-auto">
        {meetings.map((m) => (
          <li key={m.id} className="group relative">
            <button
              onClick={() => onOpen(m.id)}
              className={`w-full rounded-md px-3 py-2 pr-9 text-left text-sm transition ${
                m.id === currentId ? "bg-background ring-1 ring-accent" : "hover:bg-background"
              }`}
            >
              <span className="block truncate font-medium">{m.title || m.file_name || "未命名會議"}</span>
              <span className="mt-0.5 block text-xs text-muted">
                {m.meeting_date || m.created_at.slice(0, 10)}
                {m.duration_seconds > 0 && ` · ${formatTimestamp(m.duration_seconds)}`}
                {m.has_minutes ? " · 已有紀錄" : " · 只有逐字稿"}
              </span>
            </button>
            <button
              onClick={() => remove(m)}
              aria-label="刪除"
              title="刪除"
              className="absolute top-2 right-2 rounded px-1.5 text-muted opacity-60 hover:text-danger hover:opacity-100"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
