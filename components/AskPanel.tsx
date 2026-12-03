"use client";

// 💬 問會議問題：問「這場會議」或「所有會議」，交給 homeserver 用 Claude 訂閱回答。
// homeserver 沒開時，可以把指示（含會議資料）複製到 claude.ai 問。

import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { copyText } from "@/components/ClaudeHandoff";
import { meetingsApi, type QuestionRow } from "@/lib/client-api";

interface Props {
  passcode: string;
  meetingId: string | null;
  meetingTitle: string;
  homeserverEnabled: boolean;
}

const EXAMPLES = ["最近有哪些還沒完成的待辦？", "上次跟客戶談到的價格是多少？", "這個月做了哪些決議？"];

export default function AskPanel({ passcode, meetingId, meetingTitle, homeserverEnabled }: Props) {
  const [question, setQuestion] = useState("");
  const [scope, setScope] = useState<"all" | "meeting">("all");
  const [items, setItems] = useState<QuestionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const useMeeting = scope === "meeting" && !!meetingId;
  const waiting = items.some((q) => q.status === "pending" || q.status === "claimed");

  const load = useCallback(async () => {
    if (!passcode) return;
    try {
      setItems(await meetingsApi.listQuestions(passcode));
    } catch {
      /* 下次再試 */
    }
  }, [passcode]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 通行碼輸入後載入問答紀錄
    void load();
  }, [load]);

  // 有問題在等回答：每 5 秒更新一次
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [waiting, load]);

  async function ask() {
    const q = question.trim();
    if (!q) return;
    setBusy(true);
    setError("");
    try {
      if (homeserverEnabled) {
        const row = await meetingsApi.ask(passcode, q, useMeeting ? meetingId : null);
        setItems((list) => [row, ...list.filter((x) => x.id !== row.id)]);
        setOpen(row.id);
        setQuestion("");
      } else {
        const { prompt } = await meetingsApi.askPrompt(passcode, q, useMeeting ? meetingId : null);
        if (await copyText(prompt)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 4000);
          window.open("https://claude.ai/new", "_blank", "noopener");
        } else setError("複製失敗，請再試一次");
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    try {
      await meetingsApi.removeQuestion(passcode, id);
      setItems((list) => list.filter((x) => x.id !== id));
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <section className="rounded-xl border border-border bg-surface p-4 text-sm">
      <h2 className="mb-2 font-semibold">💬 問會議問題</h2>
      <textarea
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void ask();
        }}
        rows={3}
        placeholder={`例如：${EXAMPLES[0]}`}
        aria-label="問題"
        className="w-full rounded-md border border-border bg-background px-3 py-2"
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <label className="flex items-center gap-1">
          <input type="radio" checked={!useMeeting} onChange={() => setScope("all")} />
          所有會議
        </label>
        <label className={`flex items-center gap-1 ${meetingId ? "" : "opacity-40"}`}>
          <input type="radio" checked={useMeeting} disabled={!meetingId} onChange={() => setScope("meeting")} />
          <span className="max-w-[9rem] truncate">只問這場{meetingId && meetingTitle ? `：${meetingTitle}` : ""}</span>
        </label>
      </div>
      <button
        onClick={() => void ask()}
        disabled={!passcode || !question.trim() || busy}
        className="mt-2 w-full rounded-md bg-accent px-3 py-1.5 font-medium text-accent-fg disabled:opacity-40"
      >
        {busy ? "送出中…" : homeserverEnabled ? "問 Claude" : copied ? "已複製，貼到 claude.ai" : "複製問題給 Claude"}
      </button>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}

      {items.length > 0 && (
        <ul className="mt-3 space-y-2">
          {items.map((q) => {
            const expanded = open === q.id;
            const pending = q.status === "pending" || q.status === "claimed";
            return (
              <li key={q.id} className="rounded-md border border-border p-2">
                <div className="flex items-start gap-2">
                  <button onClick={() => setOpen(expanded ? null : q.id)} className="min-w-0 flex-1 text-left">
                    <span className="block font-medium break-words">{q.question}</span>
                    <span className="text-xs text-muted">
                      {q.scope}
                      {pending && "・Claude 回答中…"}
                      {q.status === "error" && !q.answer && "・失敗"}
                    </span>
                  </button>
                  <button
                    onClick={() => void remove(q.id)}
                    aria-label="刪除問題"
                    className="shrink-0 px-1 text-muted hover:text-danger"
                  >
                    ×
                  </button>
                </div>
                {expanded && q.answer && (
                  <article className="minutes mt-2 border-t border-border pt-2 text-sm">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{q.answer}</ReactMarkdown>
                  </article>
                )}
                {expanded && !q.answer && q.status === "error" && (
                  <p className="mt-2 text-xs text-danger">{q.error || "homeserver 處理失敗"}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
