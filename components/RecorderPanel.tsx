"use client";

import { useEffect, useRef, useState } from "react";
import { formatTimestamp } from "@/lib/audio-prep";
import { MicRecorder } from "@/lib/mic-recorder";

type RecState = "idle" | "starting" | "recording" | "paused" | "stopped";

interface Props {
  disabled: boolean;
  /** 邊錄邊辨識每段的秒數 */
  chunkSeconds: number;
  /** 每 chunkSeconds 秒左右（在安靜處切開，與停止時）交出一段 16 kHz 音訊。 */
  onChunk: (pcm: Float32Array, startSeconds: number, index: number) => void;
  onStart: () => void;
  /** 錄音中按「⭐ 標記這一刻」：傳回目前錄到第幾秒。 */
  onMark: (seconds: number) => void;
  /** recording：整場壓縮錄音（給下載與說話者標註用），瀏覽器不支援時是 null。 */
  onStop: (durationSeconds: number, recording: Blob | null) => void;
  onError: (message: string) => void;
}

export default function RecorderPanel({ disabled, chunkSeconds, onChunk, onStart, onMark, onStop, onError }: Props) {
  const [state, setState] = useState<RecState>("idle");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);
  const [marks, setMarks] = useState(0);
  const recRef = useRef<MicRecorder | null>(null);
  const callbacks = useRef({ onChunk, onStop, onError });
  useEffect(() => {
    callbacks.current = { onChunk, onStop, onError };
  });

  // 計時
  useEffect(() => {
    if (state !== "recording" && state !== "paused") return;
    const t = setInterval(() => setElapsed(recRef.current?.elapsedSeconds ?? 0), 500);
    return () => clearInterval(t);
  }, [state]);

  // 錄音中離開頁面要先確認
  useEffect(() => {
    if (state !== "recording" && state !== "paused") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state]);

  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download.url);
    },
    [download],
  );

  async function start() {
    if (!MicRecorder.isSupported()) {
      onError("這個瀏覽器不支援錄音，請改用 Safari、Chrome 或 Edge 的最新版。");
      return;
    }
    setDownload(null);
    setElapsed(0);
    setMarks(0);
    setState("starting");
    const rec = new MicRecorder({
      onChunk: (pcm, start, index) => callbacks.current.onChunk(pcm, start, index),
      onLevel: setLevel,
      onInterrupted: (reason) => {
        callbacks.current.onError(`${reason}，已自動停止錄音。`);
        void stop();
      },
    }, chunkSeconds);
    recRef.current = rec;
    try {
      await rec.start();
      onStart();
      setState("recording");
    } catch (err) {
      recRef.current = null;
      setState("idle");
      const name = (err as Error).name;
      onError(
        name === "NotAllowedError"
          ? "沒有麥克風權限。請在瀏覽器設定允許這個網站使用麥克風後再試。"
          : `無法開始錄音：${(err as Error).message}`,
      );
    }
  }

  async function stop() {
    const rec = recRef.current;
    if (!rec) return;
    recRef.current = null;
    const duration = await rec.stop();
    setElapsed(duration);
    setLevel(0);
    const recording = rec.getRecording();
    if (recording) {
      const ext = recording.type.includes("mp4") ? "m4a" : recording.type.includes("ogg") ? "ogg" : "webm";
      const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
      setDownload({ url: URL.createObjectURL(recording), name: `錄音-${stamp}.${ext}` });
    }
    setState("stopped");
    callbacks.current.onStop(duration, recording);
  }

  function togglePause() {
    const rec = recRef.current;
    if (!rec) return;
    if (rec.isPaused) {
      rec.resume();
      setState("recording");
    } else {
      rec.pause();
      setState("paused");
    }
  }

  const active = state === "recording" || state === "paused";

  return (
    <div className="rounded-lg border border-border px-4 py-5">
      <div className="flex flex-wrap items-center gap-3">
        {!active ? (
          <button
            onClick={start}
            disabled={disabled || state === "starting"}
            className="flex items-center gap-2 rounded-full bg-danger px-5 py-2.5 font-medium text-white disabled:opacity-40"
          >
            <span className="inline-block h-3 w-3 rounded-full bg-white" />
            {state === "starting" ? "準備中…" : state === "stopped" ? "重新錄一段" : "開始錄音"}
          </button>
        ) : (
          <>
            <button
              onClick={togglePause}
              className="rounded-full border border-border px-5 py-2.5 font-medium"
            >
              {state === "paused" ? "▶ 繼續" : "❚❚ 暫停"}
            </button>
            <button onClick={stop} className="rounded-full bg-foreground px-5 py-2.5 font-medium text-background">
              ■ 停止
            </button>
            <button
              onClick={() => {
                const rec = recRef.current;
                if (!rec) return;
                onMark(rec.elapsedSeconds);
                setMarks((n) => n + 1);
              }}
              disabled={state === "paused"}
              className="rounded-full border border-border px-4 py-2.5 font-medium disabled:opacity-40"
              title="把現在說的這段標成重點"
            >
              ⭐ 標記這一刻{marks > 0 ? `（${marks}）` : ""}
            </button>
          </>
        )}
        <span className="font-mono text-lg tabular-nums">{formatTimestamp(elapsed)}</span>
        {active && (
          <div className="h-2 w-24 overflow-hidden rounded bg-background" aria-label="音量">
            <div
              className={`h-full transition-[width] duration-100 ${state === "paused" ? "bg-muted" : "bg-accent"}`}
              style={{ width: `${Math.round(Math.min(1, level * 1.5) * 100)}%` }}
            />
          </div>
        )}
        {state === "paused" && <span className="text-sm text-muted">已暫停</span>}
      </div>

      {active && (
        <p className="mt-3 text-xs text-muted">
          錄音中請保持這個頁面開著、不要鎖定螢幕（手機鎖定後瀏覽器會停止收音）。每 1 分鐘會自動送出辨識，逐字稿會陸續出現在下方。
        </p>
      )}
      {!active && state !== "stopped" && (
        <p className="mt-3 text-xs text-muted">
          用這台裝置的麥克風錄音。手機或平板放在桌子中間收音效果最好。
        </p>
      )}
      {state === "stopped" && download && (
        <p className="mt-3 text-sm">
          <a href={download.url} download={download.name} className="text-accent underline">
            下載這段錄音
          </a>
          <span className="ml-2 text-xs text-muted">錄音檔不會上傳保存，需要的話請自己下載留存。</span>
        </p>
      )}
    </div>
  );
}
