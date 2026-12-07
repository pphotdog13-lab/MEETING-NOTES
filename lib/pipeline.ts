// 一鍵全自動：校正錯字 → 會議紀錄 → 翻譯 → 心智圖，交給 homeserver 依序處理。
// 每一步完成時（lib/jobs.ts 的 completeJob），伺服器用資料庫裡最新的內容組下一步的指示，
// 所以網頁關掉也會一路做完；心智圖會用剛產生的會議紀錄、翻譯會用校正後的內容。

import type { Meeting } from "./db";
import { buildMindmapPrompt } from "./mindmap-prompt";
import { buildMinutesPrompt, MINUTES_TEMPLATES, type MinutesTemplate } from "./minutes-prompt";
import { buildProofreadPrompt } from "./proofread-prompt";
import {
  buildTranslatePrompt,
  TRANSLATE_LANGUAGES,
  translationVariant,
  type TranslateLanguage,
  type TranslateSource,
} from "./translate-prompt";

export type PipelineStep = "proofread" | "minutes" | "translation" | "mindmap";

export interface PipelineOptions {
  proofread: boolean;
  /** 校正時順便推測說話者 */
  speakers: boolean;
  minutes: boolean;
  template: MinutesTemplate;
  /** 空字串代表不翻譯。 */
  translateLang: TranslateLanguage | "";
  mindmap: boolean;
}

export interface PipelineChain {
  steps: PipelineStep[];
  options: PipelineOptions;
}

export const DEFAULT_PIPELINE: PipelineOptions = {
  proofread: true,
  speakers: true,
  minutes: true,
  template: "general",
  translateLang: "",
  mindmap: true,
};

/** 整理、驗證前端送來的選項。 */
export function sanitizePipeline(raw: unknown): PipelineOptions {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const template = MINUTES_TEMPLATES.some((t) => t.id === o.template) ? (o.template as MinutesTemplate) : "general";
  const lang = TRANSLATE_LANGUAGES.some((l) => l.code === o.translateLang) ? (o.translateLang as TranslateLanguage) : "";
  return {
    proofread: o.proofread !== false,
    speakers: o.speakers !== false,
    minutes: o.minutes !== false,
    template,
    translateLang: lang,
    mindmap: o.mindmap !== false,
  };
}

export function pipelineSteps(o: PipelineOptions): PipelineStep[] {
  const steps: PipelineStep[] = [];
  if (o.proofread) steps.push("proofread");
  if (o.minutes) steps.push("minutes");
  if (o.translateLang) steps.push("translation");
  if (o.mindmap) steps.push("mindmap");
  return steps;
}

/** 用會議目前的內容組出某一步的工作。內容不夠（例如沒有逐字稿）就回傳 null，跳過這一步。 */
export function buildStep(
  step: PipelineStep,
  m: Pick<Meeting, "title" | "transcript" | "minutes" | "meeting_date" | "notes">,
  o: PipelineOptions,
  glossary = "",
): { kind: PipelineStep; variant: string; prompt: string } | null {
  if (!m.transcript.trim()) return null;
  switch (step) {
    case "proofread":
      return { kind: step, variant: "", prompt: buildProofreadPrompt({ transcript: m.transcript, notes: m.notes, glossary, speakers: o.speakers }) };
    case "minutes":
      return {
        kind: step,
        variant: "",
        prompt: buildMinutesPrompt({
          transcript: m.transcript,
          date: m.meeting_date,
          notes: m.notes,
          glossary,
          template: o.template,
        }),
      };
    case "translation": {
      if (!o.translateLang) return null;
      // 有會議紀錄就翻會議紀錄（比較常拿來給人看），沒有就翻逐字稿。
      const source: TranslateSource = m.minutes.trim() ? "minutes" : "transcript";
      const text = source === "minutes" ? m.minutes : m.transcript;
      return {
        kind: step,
        variant: translationVariant(o.translateLang, source),
        prompt: buildTranslatePrompt({ lang: o.translateLang, source, text }),
      };
    }
    case "mindmap":
      return {
        kind: step,
        variant: "",
        prompt: buildMindmapPrompt({ title: m.title, transcript: m.transcript, minutes: m.minutes }),
      };
  }
}
