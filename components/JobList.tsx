"use client";

import type { JobRow } from "@/lib/client-api";
import { outputLabel } from "@/lib/outputs";

// 這場會議交給 homeserver 的工作，以及 homeserver 是否在線。

export function jobLabel(job: Pick<JobRow, "kind" | "variant">): string {
  if (job.kind === "minutes") return "會議紀錄";
  if (job.kind === "proofread") return "校正逐字稿";
  if (job.kind === "transcribe") return "語音辨識（本機 Whisper）";
  if (job.kind === "ask") return "回答問題";
  return outputLabel(job);
}

function span(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} 秒`;
  if (s < 3600) return `${Math.round(s / 60)} 分鐘`;
  return `${Math.round(s / 3600)} 小時`;
}
export function HomeserverStatus({
  lastSeenAt,
  now,
  label = "homeserver",
}: {
  lastSeenAt: number | null;
  now: number;
  label?: string;
}) {
  const online = lastSeenAt !== null && now - lastSeenAt < 3 * 60_000;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted">
      <span className={`inline-block h-2 w-2 rounded-full ${online ? "bg-accent" : "bg-danger"}`} />
      {online
        ? `${label} 在線`
        : lastSeenAt
          ? `${label} 離線（最後上線 ${span(now - lastSeenAt)}前），工作會先排隊`
          : `${label} 還沒連上過，工作會先排隊（安裝方式見 homeserver/README.md）`}
    </span>
  );
}

interface Props {
  jobs: JobRow[];
  /** 現在時間（由父元件定時更新；渲染時不能直接呼叫 Date.now()）。 */
  now: number;
  onCancel: (job: JobRow) => void;
}

export default function JobList({ jobs, now, onCancel }: Props) {
  // 只顯示還在進行的，以及 10 分鐘內結束的。
  const shown = jobs.filter(
    (j) => j.status === "pending" || j.status === "claimed" || now - j.finished_at < 10 * 60_000,
  );
  if (shown.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm">
      {shown.map((j) => {
        const waiting = j.status === "pending" && j.not_before > now;
        return (
          <li key={j.id} className="flex flex-wrap items-center gap-x-2">
            <span>🏠 {jobLabel(j)}：</span>
            {j.status === "pending" && !waiting && <span className="text-muted">排隊中…</span>}
            {waiting && (
              <span className="text-muted">
                Claude 訂閱額度暫時用完，約 {span(j.not_before - now)}後自動重試
              </span>
            )}
            {j.status === "claimed" && (
              <span className="text-muted">
                homeserver 處理中…{j.kind === "transcribe" && j.progress > 0 ? ` ${Math.round(j.progress * 100)}%` : ""}
              </span>
            )}
            {j.status === "done" && <span className="text-accent">✓ 完成</span>}
            {j.status === "error" && <span className="text-danger">失敗：{j.error}</span>}
            {j.status === "pending" && (
              <button onClick={() => onCancel(j)} className="text-xs text-muted underline">
                取消
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
