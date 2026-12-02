"use client";

import { useEffect, useState } from "react";
import { meetingsApi, type ShareInfo } from "@/lib/client-api";

// 這場會議的唯讀分享連結：建立、複製、改「是否包含逐字稿」、停止分享。

interface Props {
  passcode: string;
  meetingId: string;
}

export default function SharePanel({ passcode, meetingId }: Props) {
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<ShareInfo | null>(null);
  const [includeTranscript, setIncludeTranscript] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    meetingsApi
      .getShare(passcode, meetingId)
      .then((s) => {
        if (cancelled) return;
        setShare(s);
        if (s) setIncludeTranscript(Boolean(s.include_transcript));
      })
      .catch((err) => !cancelled && setMessage((err as Error).message));
    return () => {
      cancelled = true;
    };
  }, [open, passcode, meetingId]);

  const url = share ? `${window.location.origin}/share/${share.token}` : "";

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="rounded-md border border-border px-3 py-1.5 text-sm">
        🔗 分享
      </button>
    );
  }

  return (
    <div className="w-full rounded-lg border border-border bg-background p-3 text-sm">
      <div className="mb-2 flex items-center justify-between">
        <span className="font-medium">🔗 唯讀分享連結</span>
        <button onClick={() => setOpen(false)} className="text-muted" aria-label="關閉">
          ✕
        </button>
      </div>
      <p className="mb-2 text-xs text-muted">
        拿到連結的人不用通行碼就能看這場會議的紀錄、心智圖和翻譯（不能修改）。隨時可以停止分享，舊連結會立刻失效。
      </p>
      <label className="mb-2 flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={includeTranscript}
          disabled={busy}
          onChange={(e) => {
            setIncludeTranscript(e.target.checked);
            if (share) void run(async () => setShare(await meetingsApi.share(passcode, meetingId, e.target.checked)));
          }}
        />
        也分享逐字稿
      </label>
      {share ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded-md border border-border bg-surface px-2 py-1 font-mono text-xs" />
            <button
              onClick={() => navigator.clipboard.writeText(url).then(() => setMessage("已複製連結"))}
              className="rounded-md border border-border px-3 py-1"
            >
              複製
            </button>
            <a href={url} target="_blank" rel="noreferrer" className="rounded-md border border-border px-3 py-1">
              開啟
            </a>
          </div>
          <button
            onClick={() => {
              if (!confirm("停止分享？舊連結會立刻失效。")) return;
              void run(async () => {
                await meetingsApi.unshare(passcode, meetingId);
                setShare(null);
              });
            }}
            disabled={busy}
            className="text-xs text-danger underline"
          >
            停止分享
          </button>
        </div>
      ) : (
        <button
          onClick={() => run(async () => setShare(await meetingsApi.share(passcode, meetingId, includeTranscript)))}
          disabled={busy}
          className="rounded-md bg-accent px-3 py-1.5 font-medium text-accent-fg disabled:opacity-40"
        >
          建立分享連結
        </button>
      )}
      {message && <p className="mt-2 text-xs text-muted">{message}</p>}
    </div>
  );
}
