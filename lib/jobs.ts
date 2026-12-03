// 交給 homeserver（claude-proxy，用 Claude 訂閱）處理的工作佇列。
//
// 流程：網頁建立工作（指示和內容與「複製給 claude.ai」的是同一份）→
// homeserver 定時 GET /api/jobs/pending 領工作 → 跑 Claude → POST /api/jobs/{id}/result 交回結果 →
// 這裡把結果存成會議紀錄或翻譯。
// 訂閱額度用完時 homeserver 回報 retry，工作回到佇列、延後再試，所以 homeserver 重開也不會掉工作。

import { timingSafeEqual } from "./auth";
import { saveAnswer } from "./ask";
import { getDb, getMeeting, saveOutput } from "./db";
import { glossaryForClaude } from "./glossary";
import { getGlossary } from "./glossary-store";
import { cleanupAudio, deleteAudio, saveTranscribeResult } from "./home-transcribe";
import { buildStep, pipelineSteps, type PipelineChain, type PipelineOptions } from "./pipeline";

export type JobKind = "minutes" | "translation" | "mindmap" | "proofread" | "ask" | "transcribe";
/** 哪一種 homeserver 程式來領：claude = claude-proxy（Claude 訂閱）；whisper = 本機語音辨識。 */
export type Worker = "claude" | "whisper";
/** 網頁可以直接為某場會議建立的工作種類（"ask" 走 lib/ask.ts）。 */
export const JOB_KINDS: readonly JobKind[] = ["minutes", "translation", "mindmap", "proofread"];
export type JobStatus = "pending" | "claimed" | "done" | "error";

export interface JobRow {
  id: string;
  meeting_id: string;
  kind: JobKind;
  variant: string;
  status: JobStatus;
  attempts: number;
  not_before: number;
  error: string;
  created_at: number;
  claimed_at: number;
  finished_at: number;
  /** 本機 Whisper 的進度（0～1）；其他工作是 0 */
  progress: number;
}

const CLAIM_TIMEOUT_MS = 20 * 60_000; // 領走 20 分鐘沒交回，視為 homeserver 當掉，放回佇列
const MAX_AGE_MS = 24 * 60 * 60_000; // 排隊超過一天就放棄
const MAX_ATTEMPTS = 8;
const RETRY_DELAYS_MS = [60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000, 3_600_000];
const HEARTBEAT_KEYS: Record<Worker, string> = { claude: "runner_last_seen", whisper: "whisper_last_seen" };

const PUBLIC_COLUMNS =
  "id, meeting_id, kind, variant, status, attempts, not_before, error, created_at, claimed_at, finished_at, progress";

export async function createJob(
  meetingId: string,
  kind: JobKind,
  variant: string,
  prompt: string,
  chain: PipelineChain | null = null,
): Promise<JobRow | null> {
  const db = await getDb();
  if (kind !== "ask") {
    const exists = await db.prepare("SELECT 1 FROM meetings WHERE id = ?").bind(meetingId).first();
    if (!exists) return null;
  }
  const now = Date.now();
  // 同一份產出若已在排隊或處理中，就不重複排。
  const dup = await db
    .prepare(
      `SELECT ${PUBLIC_COLUMNS} FROM jobs
       WHERE meeting_id = ? AND kind = ? AND variant = ? AND status IN ('pending', 'claimed')`,
    )
    .bind(meetingId, kind, variant)
    .first<JobRow>();
  if (dup) {
    // 內容可能改過（例如修了逐字稿），還沒被領走的就換成新的指示。
    if (dup.status === "pending") await db.prepare("UPDATE jobs SET prompt = ? WHERE id = ?").bind(prompt, dup.id).run();
    return dup;
  }
  const id = crypto.randomUUID();
  await db
    .prepare("INSERT INTO jobs (id, meeting_id, kind, variant, prompt, chain, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, meetingId, kind, variant, prompt, chain && chain.steps.length ? JSON.stringify(chain) : "", now)
    .run();
  return db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM jobs WHERE id = ?`).bind(id).first<JobRow>();
}

export async function listJobs(meetingId: string): Promise<JobRow[]> {
  const db = await getDb();
  const { results } = await db
    .prepare(`SELECT ${PUBLIC_COLUMNS} FROM jobs WHERE meeting_id = ? ORDER BY created_at DESC LIMIT 20`)
    .bind(meetingId)
    .all<JobRow>();
  return results;
}

export async function cancelJob(meetingId: string, jobId: string): Promise<boolean> {
  const db = await getDb();
  const job = await db
    .prepare("SELECT kind, variant FROM jobs WHERE id = ? AND meeting_id = ? AND status IN ('pending', 'error', 'done')")
    .bind(jobId, meetingId)
    .first<{ kind: JobKind; variant: string }>();
  if (job?.kind === "transcribe") await deleteAudio(job.variant);
  const r = await db
    .prepare("DELETE FROM jobs WHERE id = ? AND meeting_id = ? AND status IN ('pending', 'error', 'done')")
    .bind(jobId, meetingId)
    .run();
  return (r.meta.changes ?? 0) > 0;
}

/**
 * homeserver 領工作：先整理逾時的工作，再原子地領走最舊、可執行的一筆。
 * claude-proxy 只領 Claude 的工作；whisper worker 只領 transcribe。
 */
export async function claimNextJob(runnerId: string, worker: Worker = "claude"): Promise<(JobRow & { prompt: string }) | null> {
  const db = await getDb();
  const now = Date.now();
  const kindFilter = worker === "whisper" ? "kind = 'transcribe'" : "kind != 'transcribe'";
  if (worker === "whisper") await cleanupAudio().catch(() => {});
  await db.batch([
    db
      .prepare("UPDATE jobs SET status = 'pending', claimed_by = '' WHERE status = 'claimed' AND claimed_at < ?")
      .bind(now - CLAIM_TIMEOUT_MS),
    db
      .prepare(
        "UPDATE jobs SET status = 'error', error = '排隊超過一天，已放棄', finished_at = ? WHERE status = 'pending' AND created_at < ?",
      )
      .bind(now, now - MAX_AGE_MS),
    // 心跳：最多每分鐘寫一次，讓網頁知道 homeserver 在線。
    db
      .prepare(
        `INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(meta.value AS INTEGER) < ?2 - 60000`,
      )
      .bind(HEARTBEAT_KEYS[worker], String(now)),
  ]);
  return db
    .prepare(
      `UPDATE jobs SET status = 'claimed', claimed_at = ?1, claimed_by = ?2, attempts = attempts + 1
       WHERE id = (SELECT id FROM jobs WHERE status = 'pending' AND not_before <= ?1 AND ${kindFilter} ORDER BY created_at LIMIT 1)
       RETURNING ${PUBLIC_COLUMNS}, prompt`,
    )
    .bind(now, runnerId)
    .first<JobRow & { prompt: string }>();
}

export async function runnerLastSeen(worker: Worker = "claude"): Promise<number | null> {
  const db = await getDb();
  const row = await db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .bind(HEARTBEAT_KEYS[worker])
    .first<{ value: string }>();
  return row ? Number(row.value) : null;
}

/** 長時間的工作（本機 Whisper）回報進度；同時更新領取時間，免得被當成當掉而放回佇列。 */
export async function reportProgress(jobId: string, progress: number): Promise<boolean> {
  const db = await getDb();
  const now = Date.now();
  const r = await db
    .prepare("UPDATE jobs SET progress = ?, claimed_at = ? WHERE id = ? AND status = 'claimed'")
    .bind(Math.min(1, Math.max(0, progress)), now, jobId)
    .run();
  if ((r.meta.changes ?? 0) === 0) return false;
  await db
    .prepare(
      `INSERT INTO meta (key, value) VALUES (?1, ?2)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE CAST(meta.value AS INTEGER) < ?2 - 60000`,
    )
    .bind(HEARTBEAT_KEYS.whisper, String(now))
    .run();
  return true;
}

/** 一鍵全自動：從第一個有內容可做的步驟開始排。 */
export async function startPipeline(meetingId: string, options: PipelineOptions): Promise<JobRow | null> {
  const m = await getMeeting(meetingId);
  if (!m) return null;
  return enqueueNextStep(meetingId, { steps: pipelineSteps(options), options });
}

async function enqueueNextStep(meetingId: string, chain: PipelineChain): Promise<JobRow | null> {
  const m = await getMeeting(meetingId);
  if (!m) return null;
  const steps = [...chain.steps];
  const glossary = glossaryForClaude(await getGlossary());
  while (steps.length) {
    const step = steps.shift()!;
    const built = buildStep(step, m, chain.options, glossary);
    if (built) return createJob(meetingId, built.kind, built.variant, built.prompt, { steps, options: chain.options });
  }
  return null;
}

/** homeserver 交回結果：存進會議，工作標成完成；如果是一鍵全自動，接著排下一步。 */
export async function completeJob(jobId: string, output: string): Promise<JobRow | null> {
  const db = await getDb();
  const job = await db
    .prepare(`SELECT ${PUBLIC_COLUMNS}, chain FROM jobs WHERE id = ?`)
    .bind(jobId)
    .first<JobRow & { chain: string }>();
  if (!job) return null;
  const text = stripFence(output);
  if (job.kind === "ask") await saveAnswer(job.variant, text);
  else if (job.kind === "transcribe") {
    try {
      await saveTranscribeResult(db, job.meeting_id, job.variant, output);
    } catch (err) {
      return failJob(jobId, err instanceof Error ? err.message : String(err), false);
    }
  }
  else if (job.kind === "minutes") await saveMinutesResult(db, job.meeting_id, text);
  else if (job.kind === "proofread") await saveProofreadResult(db, job.meeting_id, text);
  else await saveOutput(job.meeting_id, job.kind, job.variant, text);
  await db
    .prepare("UPDATE jobs SET status = 'done', error = '', progress = 1, finished_at = ? WHERE id = ?")
    .bind(Date.now(), jobId)
    .run();
  if (job.chain) {
    try {
      await enqueueNextStep(job.meeting_id, JSON.parse(job.chain) as PipelineChain);
    } catch (err) {
      console.error("pipeline next step failed", err);
    }
  }
  const { chain: _chain, ...row } = job;
  void _chain;
  return { ...row, status: "done" };
}

/** homeserver 回報失敗。retry=true（例如訂閱額度用完）就延後放回佇列。 */
export async function failJob(jobId: string, error: string, retry: boolean): Promise<JobRow | null> {
  const db = await getDb();
  const job = await db.prepare(`SELECT ${PUBLIC_COLUMNS} FROM jobs WHERE id = ?`).bind(jobId).first<JobRow>();
  if (!job) return null;
  const delay = RETRY_DELAYS_MS[Math.min(job.attempts - 1, RETRY_DELAYS_MS.length - 1)] ?? RETRY_DELAYS_MS[0];
  if (retry && job.attempts < MAX_ATTEMPTS) {
    await db
      .prepare("UPDATE jobs SET status = 'pending', claimed_by = '', not_before = ?, error = ? WHERE id = ?")
      .bind(Date.now() + delay, error.slice(0, 500), jobId)
      .run();
    return { ...job, status: "pending" };
  }
  await db
    .prepare("UPDATE jobs SET status = 'error', error = ?, finished_at = ? WHERE id = ?")
    .bind(error.slice(0, 500), Date.now(), jobId)
    .run();
  return { ...job, status: "error" };
}

async function saveMinutesResult(db: D1Database, meetingId: string, minutes: string) {
  const m = await db
    .prepare("SELECT title, file_name FROM meetings WHERE id = ?")
    .bind(meetingId)
    .first<{ title: string; file_name: string }>();
  if (!m) return;
  // 標題還是預設值（空白、檔名、或「錄音 日期」）時，改用會議紀錄的 "# 標題"。
  const isDefault =
    !m.title || m.title === m.file_name.replace(/\.[^.]+$/, "") || /^錄音 \d{4}-\d{2}-\d{2}/.test(m.title);
  const h1 = minutes.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const title = isDefault && h1 ? h1 : m.title;
  await db
    .prepare("UPDATE meetings SET minutes = ?, title = ?, updated_at = ? WHERE id = ?")
    .bind(minutes, title, new Date().toISOString(), meetingId)
    .run();
}

/**
 * 校正後的逐字稿取代目前的逐字稿；第一次校正前，先把原本的版本存成 outputs（kind=original），
 * 讓使用者可以還原。
 */
async function saveProofreadResult(db: D1Database, meetingId: string, transcript: string) {
  const m = await db.prepare("SELECT transcript FROM meetings WHERE id = ?").bind(meetingId).first<{ transcript: string }>();
  if (!m) return;
  const hasOriginal = await db
    .prepare("SELECT 1 FROM outputs WHERE meeting_id = ? AND kind = 'original'")
    .bind(meetingId)
    .first();
  if (!hasOriginal && m.transcript.trim()) await saveOutput(meetingId, "original", "", m.transcript);
  await db
    .prepare("UPDATE meetings SET transcript = ?, updated_at = ? WHERE id = ?")
    .bind(transcript, new Date().toISOString(), meetingId)
    .run();
}

/** Claude 偶爾會把整份輸出包在 ```markdown … ``` 裡，拆掉外框。 */
function stripFence(text: string): string {
  const m = text.trim().match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  return (m ? m[1] : text).trim();
}

export function runnerAuthError(request: Request): Response | null {
  const secret = process.env.JOB_RUNNER_SECRET;
  if (!secret) return Response.json({ error: "JOB_RUNNER_SECRET 未設定" }, { status: 503 });
  if (!timingSafeEqual(request.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}
