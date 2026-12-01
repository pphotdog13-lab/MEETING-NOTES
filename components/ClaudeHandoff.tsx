"use client";

import { useState } from "react";

// 交給 claude.ai（用 Claude 訂閱）處理：指示已經複製好，使用者貼到 claude.ai，
// 再把 Claude 的回覆貼回來存檔。會議紀錄、翻譯等都共用這個流程。

export interface HandoffTask {
  /** 同一時間只會有一個任務；key 不同代表換了任務。 */
  key: string;
  title: string;
  prompt: string;
  /** 自動複製成功與否；失敗時改顯示文字讓使用者手動複製。 */
  copied: boolean;
  saveLabel: string;
  placeholder: string;
}

/** 複製到剪貼簿；瀏覽器不允許時回傳 false。要在點擊事件裡呼叫。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

interface Props {
  task: HandoffTask;
  onSave: (text: string) => void | Promise<void>;
  onClose: () => void;
}

export default function ClaudeHandoff({ task, onSave, onClose }: Props) {
  const [pasteText, setPasteText] = useState("");
  const [copied, setCopied] = useState(task.copied);
  const [saving, setSaving] = useState(false);

  return (
    <section className="mt-6 rounded-xl border-2 border-accent bg-surface p-5">
      <h2 className="mb-2 font-semibold">{task.title}</h2>
      {copied && <p className="mb-3 text-sm text-accent">✓ 已複製指示和內容</p>}
      <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm leading-relaxed">
        <li>
          開啟{" "}
          <a href="https://claude.ai/new" target="_blank" rel="noreferrer" className="text-accent underline">
            claude.ai 新對話
          </a>
          ，貼上（電腦按 Ctrl+V，手機長按貼上）後送出。
        </li>
        <li>Claude 回覆完，按回覆下方的「複製」按鈕。</li>
        <li>貼到下面的框裡，按「{task.saveLabel}」。</li>
      </ol>
      {!copied && (
        <label className="mb-3 block text-sm">
          <span className="mb-1 block text-danger">瀏覽器不允許自動複製，請點進框內全選後複製：</span>
          <textarea
            readOnly
            value={task.prompt}
            onFocus={(e) => e.currentTarget.select()}
            rows={4}
            className="w-full rounded-md border border-border bg-background p-2 font-mono text-xs"
          />
        </label>
      )}
      <textarea
        value={pasteText}
        onChange={(e) => setPasteText(e.target.value)}
        placeholder={task.placeholder}
        rows={8}
        className="w-full rounded-md border border-border bg-background p-3 text-sm leading-relaxed"
      />
      <div className="mt-3 flex flex-wrap gap-3">
        <button
          onClick={async () => {
            setSaving(true);
            try {
              await onSave(pasteText.trim());
            } finally {
              setSaving(false);
            }
          }}
          disabled={!pasteText.trim() || saving}
          className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
        >
          {task.saveLabel}
        </button>
        <button
          onClick={async () => setCopied(await copyText(task.prompt))}
          className="rounded-md border border-border px-4 py-2"
        >
          再複製一次
        </button>
        <button onClick={onClose} className="rounded-md border border-border px-4 py-2">
          取消
        </button>
      </div>
    </section>
  );
}
