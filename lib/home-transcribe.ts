// 在 homeserver 跑語音辨識（本機 Whisper，不花 Workers AI 額度）。
//
// 流程：網頁把錄音檔切成 1 MB 一塊上傳（存在 D1 的 audio_parts，base64 文字）→ 建立 transcribe 工作 →
// homeserver 的 whisper worker（homeserver/whisper_worker.py）用 GET /api/jobs/pending?worker=whisper 領工作、
// 下載各塊、辨識、途中回報進度 → 交回各段的時間與文字 → 這裡排成逐字稿存進會議，刪掉音檔。
// 一般的 claude-proxy 不會領到這種工作（見 lib/jobs.ts 的 claimNextJob）。

import { cleanSegments } from "./hallucination";
import { getDb } from "./db";
import { createJob, type JobRow } from "./jobs";
import { pipelineSteps, type PipelineOptions } from "./pipeline";
import { formatTimestamp, refineSegments, type Segment } from "./segments";
import { applyFixes, whisperVocab } from "./glossary";
import { getGlossary } from "./glossary-store";
import { whisperPrompt } from "./whisper-prompt";

export const AUDIO_PART_BYTES = 1024 * 1024;
export const MAX_AUDIO_BYTES = 150 * 1024 * 1024;
const PART_MAX_AGE_MS = 3 * 24 * 60 * 60_000;

/** transcribe 工作的 prompt 欄位（JSON），給 whisper worker 看。 */
export interface TranscribeSpec {
  uploadId: string;
  parts: number;
  size: number;
  fileName: string;
  mime: string;
  /** "zh" / "en" / ""（自動偵測） */
  language: string;
  /** Whisper 的 initial_prompt */
  prompt: string;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function putAudioPart(meetingId: string, uploadId: string, idx: number, bytes: Uint8Array) {
  const db = await getDb();
  await db
    .prepare(
      `INSERT INTO audio_parts (upload_id, idx, meeting_id, data, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (upload_id, idx) DO UPDATE SET data = excluded.data`,
    )
    .bind(uploadId, idx, meetingId, toBase64(bytes), Date.now())
    .run();
}

export async function getAudioPart(uploadId: string, idx: number): Promise<Uint8Array | null> {
  const db = await getDb();
  const row = await db
    .prepare("SELECT data FROM audio_parts WHERE upload_id = ? AND idx = ?")
    .bind(uploadId, idx)
    .first<{ data: string }>();
  return row ? fromBase64(row.data) : null;
}

export async function deleteAudio(uploadId: string) {
  const db = await getDb();
  await db.prepare("DELETE FROM audio_parts WHERE upload_id = ?").bind(uploadId).run();
}

/** 清掉沒人要的音檔（工作被取消、過期、上傳到一半放棄）。 */
export async function cleanupAudio() {
  const db = await getDb();
  await db
    .prepare(
      `DELETE FROM audio_parts WHERE created_at < ?1 OR meeting_id NOT IN (SELECT id FROM meetings)`,
    )
    .bind(Date.now() - PART_MAX_AGE_MS)
    .run();
}

export async function createTranscribeJob(
  meetingId: string,
  input: { uploadId: string; parts: number; size: number; fileName: string; mime: string; language: string },
  pipeline: PipelineOptions | null,
): Promise<{ job: JobRow } | { error: string }> {
  const db = await getDb();
  const m = await db.prepare("SELECT notes FROM meetings WHERE id = ?").bind(meetingId).first<{ notes: string }>();
  if (!m) return { error: "找不到這筆紀錄" };
  const { n } = (await db
    .prepare("SELECT COUNT(*) AS n FROM audio_parts WHERE upload_id = ? AND meeting_id = ?")
    .bind(input.uploadId, meetingId)
    .first<{ n: number }>())!;
  if (n !== input.parts) return { error: `音檔還沒傳完（${n}/${input.parts}）` };
  const spec: TranscribeSpec = {
    ...input,
    language: input.language === "auto" ? "" : input.language,
    prompt: whisperPrompt(whisperVocab(m.notes, await getGlossary())),
  };
  const chain = pipeline ? { steps: pipelineSteps(pipeline), options: pipeline } : null;
  const job = await createJob(meetingId, "transcribe", input.uploadId, JSON.stringify(spec), chain);
  return job ? { job } : { error: "建立工作失敗" };
}

/** whisper worker 交回的結果：{ segments: [{start,end,text}], duration }，排成「[mm:ss] 一句」的逐字稿。 */
export function transcriptFromResult(output: string): { transcript: string; duration: number } {
  let data: { segments?: Segment[]; duration?: number; text?: string };
  try {
    data = JSON.parse(output);
  } catch {
    return { transcript: output.trim(), duration: 0 }; // 舊版 worker：直接給文字
  }
  const duration = Number(data.duration) || 0;
  const segments = cleanSegments(refineSegments({
    segments: (data.segments ?? []).map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text ?? "") })),
    text: data.text ?? "",
    duration,
    offset: 0,
  }));
  return {
    transcript: segments
      .filter((s) => s.text.trim())
      .map((s) => `[${formatTimestamp(s.start)}] ${s.text.trim()}`)
      .join("\n"),
    duration,
  };
}

export async function saveTranscribeResult(db: D1Database, meetingId: string, uploadId: string, output: string) {
  const parsed = transcriptFromResult(output);
  const duration = parsed.duration;
  const transcript = applyFixes(parsed.transcript, (await getGlossary()).fixes);
  if (!transcript) throw new Error("沒有辨識到任何語音內容");
  await db
    .prepare(
      `UPDATE meetings SET transcript = ?, duration_seconds = CASE WHEN ? > 0 THEN ? ELSE duration_seconds END, updated_at = ?
       WHERE id = ?`,
    )
    .bind(transcript, duration, duration, new Date().toISOString(), meetingId)
    .run();
  await deleteAudio(uploadId);
}
