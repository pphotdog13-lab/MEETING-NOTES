"use client";

// 一鍵全自動：校正錯字 → 會議紀錄 → 翻譯 → 心智圖，交給 homeserver 依序處理。
// 勾選的項目和「轉完逐字稿後自動執行」存在這台裝置的 localStorage。

import { TRANSLATE_LANGUAGES, type TranslateLanguage } from "@/lib/translate-prompt";

export interface PipelineSettings {
  proofread: boolean;
  /** 校正時順便推測說話者 */
  speakers: boolean;
  minutes: boolean;
  translateLang: TranslateLanguage | "";
  mindmap: boolean;
  /** 轉完逐字稿後自動執行 */
  auto: boolean;
}

export const DEFAULT_PIPELINE_SETTINGS: PipelineSettings = {
  proofread: true,
  speakers: true,
  minutes: true,
  translateLang: "",
  mindmap: true,
  auto: false,
};

export const PIPELINE_KEY = "meeting-notes:pipeline";

export function parsePipelineSettings(raw: string): PipelineSettings {
  try {
    const o = JSON.parse(raw) as Partial<PipelineSettings>;
    return {
      proofread: o.proofread !== false,
      speakers: o.speakers !== false,
      minutes: o.minutes !== false,
      translateLang: TRANSLATE_LANGUAGES.some((l) => l.code === o.translateLang)
        ? (o.translateLang as TranslateLanguage)
        : "",
      mindmap: o.mindmap !== false,
      auto: o.auto === true,
    };
  } catch {
    return DEFAULT_PIPELINE_SETTINGS;
  }
}

export function pipelineHasSteps(s: PipelineSettings): boolean {
  return s.proofread || s.minutes || !!s.translateLang || s.mindmap;
}

export default function PipelinePanel({
  settings,
  onChange,
  onRun,
  canRun,
}: {
  settings: PipelineSettings;
  onChange: (s: PipelineSettings) => void;
  onRun: () => void;
  canRun: boolean;
}) {
  const set = (patch: Partial<PipelineSettings>) => onChange({ ...settings, ...patch });
  const box = (key: "proofread" | "speakers" | "minutes" | "mindmap", label: string, disabled = false) => (
    <label className={`flex items-center gap-1 ${disabled ? "opacity-40" : ""}`}>
      <input type="checkbox" checked={settings[key]} disabled={disabled} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );
  return (
    <div className="space-y-2 rounded-lg border border-accent/40 bg-background/50 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <button
          onClick={onRun}
          disabled={!canRun || !pipelineHasSteps(settings)}
          className="rounded-md bg-accent px-4 py-2 font-medium text-accent-fg disabled:opacity-40"
          title="依序交給 homeserver：校正錯字 → 會議紀錄 → 翻譯 → 心智圖，網頁關掉也會繼續做完"
        >
          ⚡ 一鍵全部產生
        </button>
        {box("proofread", "校正錯字")}
        {box("speakers", "推測說話者", !settings.proofread)}
        {box("minutes", "會議紀錄")}
        <label className="flex items-center gap-1">
          翻譯
          <select
            value={settings.translateLang}
            onChange={(e) => set({ translateLang: e.target.value as TranslateLanguage | "" })}
            aria-label="一鍵翻譯語言"
            className="rounded-md border border-border bg-background px-1 py-0.5"
          >
            <option value="">不翻</option>
            {TRANSLATE_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        {box("mindmap", "心智圖")}
      </div>
      <label className="flex items-center gap-1 text-xs text-muted">
        <input type="checkbox" checked={settings.auto} onChange={(e) => set({ auto: e.target.checked })} />
        轉完逐字稿後自動執行（上傳、錄音、錄音筆都適用）
      </label>
    </div>
  );
}
