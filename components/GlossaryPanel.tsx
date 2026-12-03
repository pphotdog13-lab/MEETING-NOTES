"use client";

// 📚 常用詞庫編輯器：一次設定，每場會議的語音辨識與 Claude 校正都會用到（存在網站上，所有裝置共用）。

import { useState } from "react";
import { meetingsApi } from "@/lib/client-api";
import { applyFixes, parseGlossary } from "@/lib/glossary";

interface Props {
  passcode: string;
  text: string;
  onSaved: (text: string) => void;
  /** 目前的逐字稿（可以把固定更正直接套用上去） */
  transcript: string;
  onApplyToTranscript: (fixed: string) => void;
}

const EXAMPLE = `首都機場、桃園機場、長榮航空、華航
首途 → 首都
長榮航公司 → 長榮航空`;

export default function GlossaryPanel({ passcode, text, onSaved, transcript, onApplyToTranscript }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  const saved = parseGlossary(text);
  const parsed = parseGlossary(draft);
  const count = saved.terms.length + saved.fixes.length;
  const fixedTranscript = transcript ? applyFixes(transcript, saved.fixes) : "";
  const canApply = !!transcript && fixedTranscript !== transcript;

  async function save() {
    setSaving(true);
    setMessage("");
    try {
      const t = await meetingsApi.saveGlossary(passcode, draft);
      onSaved(t);
      setMessage("已儲存：之後的語音辨識和校正都會用到。");
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={() => {
            setDraft(text);
            setOpen((o) => !o);
            setMessage("");
          }}
          className="rounded-md border border-border px-3 py-1 text-xs"
          aria-expanded={open}
        >
          📚 常用詞庫{count > 0 ? `（${count}）` : ""}
        </button>
        {canApply && (
          <button
            onClick={() => onApplyToTranscript(fixedTranscript)}
            className="rounded-md border border-accent px-3 py-1 text-xs text-accent"
            title="把詞庫裡的固定更正（例如 首途 → 首都）套用到目前的逐字稿"
          >
            套用詞庫更正到這份逐字稿
          </button>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-border p-3">
          <p className="text-xs text-muted">
            一次設定，每場會議都適用。用換行或頓號分隔：
            <br />・一般詞（人名、地名、公司、產品）：語音辨識時當提示，Claude 校正時當正確寫法
            <br />・<b>錯 → 對</b>：常聽錯的詞，辨識完直接自動更正（不用等 Claude）
          </p>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={6}
            placeholder={EXAMPLE}
            aria-label="常用詞庫"
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-xs"
          />
          <p className="text-xs text-muted">
            {parsed.terms.length} 個詞、{parsed.fixes.length} 個固定更正
            {parsed.fixes.length > 0 && `（${parsed.fixes.map((f) => `${f.from}→${f.to}`).join("、")}）`}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void save()}
              disabled={saving || draft.trim() === text.trim()}
              className="rounded-md bg-accent px-3 py-1 text-xs font-medium text-accent-fg disabled:opacity-40"
            >
              {saving ? "儲存中…" : "儲存詞庫"}
            </button>
            {message && <span className="text-xs text-muted">{message}</span>}
          </div>
        </div>
      )}
    </div>
  );
}
