"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { formatTimestamp, prepareAudio } from "@/lib/audio-prep";

type Stage = "idle" | "preparing" | "transcribing" | "transcribed" | "summarizing" | "done";

interface Segment {
  start: number;
  end: number;
  text: string;
}

const PASSCODE_KEY = "meeting-notes:passcode";

function readStored(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* 無痕模式等情況存不了就算了 */
  }
}

function todayString(): string {
  const d = new Date();
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 錄音筆檔名像 call_2026-12-01_09-41-32.opus，從裡面抓日期。 */
function dateFromFileName(name: string): string | null {
  const m = name.match(/(\d{4})[-_](\d{2})[-_](\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function download(filename: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

async function apiError(res: Response): Promise<string> {
  const data = (await res.json().catch(() => null)) as { error?: string } | null;
  return data?.error ?? `HTTP ${res.status}`;
}

export default function Home() {
  const [passcode, setPasscode] = useState("");
  const [language, setLanguage] = useState("zh");
  const [file, setFile] = useState<File | null>(null);
  const [date, setDate] = useState(todayString);
  const [notes, setNotes] = useState("");
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0, seconds: 0 });
  const [transcript, setTranscript] = useState("");
  const [minutes, setMinutes] = useState("");
  const [error, setError] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const stored = readStored(PASSCODE_KEY);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- localStorage 只能在瀏覽器端讀
    if (stored) setPasscode(stored);
  }, []);

  const busy = stage === "preparing" || stage === "transcribing" || stage === "summarizing";

  const pickFile = useCallback((f: File | undefined) => {
    if (!f) return;
    setFile(f);
    setTranscript("");
    setMinutes("");
    setError("");
    setStage("idle");
    const d = dateFromFileName(f.name);
    if (d) setDate(d);
  }, []);

  async function transcribe() {
    if (!file) return;
    setError("");
    setMinutes("");
    setTranscript("");
    const abort = new AbortController();
    abortRef.current = abort;
    const lines: string[] = [];
    try {
      setStage("preparing");
      const prepared = await prepareAudio(file);
      setProgress({ done: 0, total: prepared.chunkCount, seconds: prepared.durationSeconds });
      setStage("transcribing");

      let context = "";
      for await (const chunk of prepared.chunks()) {
        const form = new FormData();
        form.append("audio", chunk.wav, `chunk-${chunk.index}.wav`);
        form.append("language", language);
        form.append("context", context);
        form.append("offset", String(chunk.startSeconds));
        const res = await fetch("/api/transcribe", {
          method: "POST",
          headers: { "x-passcode": passcode },
          body: form,
          signal: abort.signal,
        });
        if (!res.ok) throw new Error(await apiError(res));
        const data = (await res.json()) as { text: string; segments: Segment[] };
        if (data.segments.length > 0) {
          for (const s of data.segments) lines.push(`[${formatTimestamp(s.start)}] ${s.text}`);
        } else if (data.text) {
          lines.push(`[${formatTimestamp(chunk.startSeconds)}] ${data.text}`);
        }
        context = data.text || context;
        setTranscript(lines.join("\n"));
        setProgress((p) => ({ ...p, done: chunk.index + 1 }));
      }
      if (lines.length === 0) throw new Error("沒有辨識到任何語音內容。");
      setStage("transcribed");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError((err as Error).message);
      setStage(lines.length > 0 ? "transcribed" : "idle");
    } finally {
      abortRef.current = null;
    }
  }

  async function summarize() {
    setError("");
    setMinutes("");
    setStage("summarizing");
    const abort = new AbortController();
    abortRef.current = abort;
    try {
      const res = await fetch("/api/minutes", {
        method: "POST",
        headers: { "content-type": "application/json", "x-passcode": passcode },
        body: JSON.stringify({ transcript, date, notes }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) throw new Error(await apiError(res));
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
        setMinutes(text);
      }
      setStage("done");
    } catch (err) {
      if ((err as Error).name !== "AbortError") setError((err as Error).message);
      setStage("transcribed");
    } finally {
      abortRef.current = null;
    }
  }

  const baseName = file ? file.name.replace(/\.[^.]+$/, "") : "meeting";

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:py-12">
      <header className="mb-8">
        <h1 className="text-2xl font-bold">會議紀錄</h1>
        <p className="mt-1 text-sm text-muted">上傳錄音筆的錄音檔 → 轉成逐字稿 → 自動整理成會議紀錄</p>
      </header>

      <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block text-sm">
            <span className="mb-1 block text-muted">通行碼</span>
            <input
              type="password"
              value={passcode}
              onChange={(e) => {
                setPasscode(e.target.value);
                writeStored(PASSCODE_KEY, e.target.value);
              }}
              className="w-full rounded-md border border-border bg-background px-3 py-2"
              autoComplete="current-password"
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">會議語言</span>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2"
            >
              <option value="zh">中文（可中英夾雜）</option>
              <option value="en">英文</option>
              <option value="auto">自動偵測</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted">會議日期</span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2"
            />
          </label>
        </div>

        <div
          role="button"
          tabIndex={0}
          onClick={() => inputRef.current?.click()}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            pickFile(e.dataTransfer.files[0]);
          }}
          className={`cursor-pointer rounded-lg border-2 border-dashed px-4 py-8 text-center transition ${
            dragOver ? "border-accent bg-background" : "border-border"
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept=".opus,.ogg,.mp3,.m4a,.wav,.webm,.aac,audio/*"
            className="hidden"
            onChange={(e) => pickFile(e.target.files?.[0])}
          />
          {file ? (
            <p>
              <span className="font-medium break-all">{file.name}</span>
              <span className="ml-2 text-sm text-muted">
                {file.size < 1024 * 1024
                  ? `${Math.ceil(file.size / 1024)} KB`
                  : `${(file.size / 1024 / 1024).toFixed(1)} MB`}
              </span>
            </p>
          ) : (
            <p className="text-muted">把錄音檔拖到這裡，或點一下選擇檔案（錄音筆 D 槽的 .opus 也可以）</p>
          )}
        </div>

        <label className="block text-sm">
          <span className="mb-1 block text-muted">補充說明（選填：與會者、會議背景，可讓紀錄更準確）</span>
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="例如：與會者 Amy、Ben；Q1 行銷預算檢討"
            className="w-full rounded-md border border-border bg-background px-3 py-2"
          />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={transcribe}
            disabled={!file || !passcode || busy}
            className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
          >
            1. 轉成逐字稿
          </button>
          <button
            onClick={summarize}
            disabled={!transcript.trim() || !passcode || busy}
            className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
          >
            2. 產生會議紀錄
          </button>
          {busy && (
            <button onClick={() => abortRef.current?.abort()} className="rounded-md border border-border px-4 py-2">
              停止
            </button>
          )}
        </div>

        {stage === "preparing" && <p className="text-sm text-muted">正在讀取與轉換音檔…</p>}
        {stage === "transcribing" && (
          <div className="text-sm text-muted">
            <p>
              語音辨識中：第 {Math.min(progress.done + 1, progress.total)} / {progress.total} 段（總長{" "}
              {formatTimestamp(progress.seconds)}）
            </p>
            <div className="mt-2 h-2 overflow-hidden rounded bg-background">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
              />
            </div>
          </div>
        )}
        {stage === "summarizing" && <p className="text-sm text-muted">Claude 正在整理會議紀錄…</p>}
        {error && <p className="text-sm text-danger">{error}</p>}
      </section>

      {transcript && (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold">逐字稿</h2>
            <button
              onClick={() => download(`${baseName}-逐字稿.txt`, transcript, "text/plain")}
              className="rounded-md border border-border px-3 py-1 text-sm"
            >
              下載
            </button>
          </div>
          <p className="mb-2 text-xs text-muted">可以直接修改錯字，再按「產生會議紀錄」。</p>
          <textarea
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            readOnly={stage === "transcribing"}
            rows={12}
            className="w-full rounded-md border border-border bg-background p-3 font-mono text-sm leading-relaxed"
          />
        </section>
      )}

      {minutes && (
        <section className="mt-6 rounded-xl border border-border bg-surface p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold">會議紀錄</h2>
            <div className="flex gap-2">
              <button
                onClick={() => navigator.clipboard.writeText(minutes)}
                className="rounded-md border border-border px-3 py-1 text-sm"
              >
                複製
              </button>
              <button
                onClick={() => download(`${baseName}-會議紀錄.md`, minutes)}
                className="rounded-md border border-border px-3 py-1 text-sm"
              >
                下載 .md
              </button>
            </div>
          </div>
          <article className="minutes">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{minutes}</ReactMarkdown>
          </article>
        </section>
      )}
    </main>
  );
}
