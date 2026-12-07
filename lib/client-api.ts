// 前端呼叫 /api/* 的小工具：統一帶通行碼、統一處理錯誤訊息。

import type { QuestionRow } from "./ask";
import type { Meeting, MeetingInput, MeetingOutput, MeetingSummary } from "./db";
import type { JobKind, JobRow } from "./jobs";
import type { PipelineOptions } from "./pipeline";
import type { ShareInfo } from "./shares";

export type { JobKind, JobRow, Meeting, MeetingInput, MeetingOutput, MeetingSummary, QuestionRow, ShareInfo };

export interface HomeserverConfig {
  enabled: boolean;
  lastSeenAt: number | null;
  whisperLastSeenAt: number | null;
}

export async function apiError(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  try {
    const data = JSON.parse(body) as { error?: string };
    if (data?.error) return data.error;
  } catch {
    /* 不是 JSON：通常是 Cloudflare 平台本身的錯誤頁 */
  }
  // Cloudflare 錯誤頁裡有「Error 1102」之類的代碼，留下來方便查原因
  const code = body.match(/Error (1\d{3})/)?.[1];
  if (res.status === 503 || res.status === 502 || res.status === 504) {
    return `伺服器暫時沒回應（HTTP ${res.status}${code ? `，Cloudflare ${code}` : ""}），請稍等一下再按一次。`;
  }
  return `HTTP ${res.status}${code ? `（Cloudflare ${code}）` : ""}`;
}

/** 伺服器暫時性錯誤（太忙、逾時）：值得自動重試。 */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function call<T>(passcode: string, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-passcode", passcode);
  if (init.body && typeof init.body === "string") headers.set("content-type", "application/json");
  const res = await fetch(path, { ...init, headers });
  if (!res.ok) throw new Error(await apiError(res));
  return (await res.json()) as T;
}

export const meetingsApi = {
  list: (passcode: string, q = "") =>
    call<{ meetings: MeetingSummary[] }>(passcode, `/api/meetings?q=${encodeURIComponent(q)}`).then(
      (r) => r.meetings,
    ),
  get: (passcode: string, id: string) =>
    call<{ meeting: Meeting }>(passcode, `/api/meetings/${id}`).then((r) => r.meeting),
  create: (passcode: string, input: MeetingInput) =>
    call<{ meeting: Meeting }>(passcode, "/api/meetings", {
      method: "POST",
      body: JSON.stringify(input),
    }).then((r) => r.meeting),
  update: (passcode: string, id: string, input: MeetingInput) =>
    call<{ meeting: Meeting }>(passcode, `/api/meetings/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }).then((r) => r.meeting),
  remove: (passcode: string, id: string) =>
    call<{ ok: true }>(passcode, `/api/meetings/${id}`, { method: "DELETE" }),
  saveOutput: (passcode: string, id: string, kind: string, variant: string, content: string) =>
    call<{ output: MeetingOutput }>(passcode, `/api/meetings/${id}/outputs`, {
      method: "PUT",
      body: JSON.stringify({ kind, variant, content }),
    }).then((r) => r.output),
  removeOutput: (passcode: string, id: string, kind: string, variant: string) =>
    call<{ ok: true }>(
      passcode,
      `/api/meetings/${id}/outputs?kind=${encodeURIComponent(kind)}&variant=${encodeURIComponent(variant)}`,
      { method: "DELETE" },
    ),
  listJobs: (passcode: string, id: string) =>
    call<{ jobs: JobRow[] }>(passcode, `/api/meetings/${id}/jobs`).then((r) => r.jobs),
  createJob: (passcode: string, id: string, kind: JobKind, variant: string, prompt: string) =>
    call<{ job: JobRow }>(passcode, `/api/meetings/${id}/jobs`, {
      method: "POST",
      body: JSON.stringify({ kind, variant, prompt }),
    }).then((r) => r.job),
  cancelJob: (passcode: string, id: string, jobId: string) =>
    call<{ ok: true }>(passcode, `/api/meetings/${id}/jobs?job=${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }),
  config: (passcode: string) =>
    call<{ homeserver: HomeserverConfig }>(passcode, "/api/config"),
  getShare: (passcode: string, id: string) =>
    call<{ share: ShareInfo | null }>(passcode, `/api/meetings/${id}/share`).then((r) => r.share),
  share: (passcode: string, id: string, includeTranscript: boolean) =>
    call<{ share: ShareInfo }>(passcode, `/api/meetings/${id}/share`, {
      method: "POST",
      body: JSON.stringify({ includeTranscript }),
    }).then((r) => r.share),
  unshare: (passcode: string, id: string) =>
    call<{ ok: true }>(passcode, `/api/meetings/${id}/share`, { method: "DELETE" }),
  startPipeline: (passcode: string, id: string, options: PipelineOptions) =>
    call<{ job: JobRow }>(passcode, `/api/meetings/${id}/pipeline`, {
      method: "POST",
      body: JSON.stringify({ options }),
    }).then((r) => r.job),
  /** 錄音檔切塊上傳（給 homeserver 的本機 Whisper）。 */
  uploadAudioPart: async (passcode: string, id: string, uploadId: string, part: number, data: Blob) => {
    const res = await fetch(`/api/meetings/${id}/audio?upload=${uploadId}&part=${part}`, {
      method: "PUT",
      headers: { "x-passcode": passcode, "content-type": "application/octet-stream" },
      body: data,
    });
    if (!res.ok) throw new Error(await apiError(res));
  },
  startHomeTranscribe: (
    passcode: string,
    id: string,
    body: {
      uploadId: string;
      parts: number;
      size: number;
      fileName: string;
      mime: string;
      language: string;
      pipeline: PipelineOptions | null;
    },
  ) =>
    call<{ job: JobRow }>(passcode, `/api/meetings/${id}/transcribe-job`, {
      method: "POST",
      body: JSON.stringify(body),
    }).then((r) => r.job),
  listQuestions: (passcode: string) =>
    call<{ questions: QuestionRow[] }>(passcode, "/api/ask").then((r) => r.questions),
  ask: (passcode: string, question: string, meetingId: string | null) =>
    call<{ question: QuestionRow }>(passcode, "/api/ask", {
      method: "POST",
      body: JSON.stringify({ question, meetingId }),
    }).then((r) => r.question),
  askPrompt: (passcode: string, question: string, meetingId: string | null) =>
    call<{ prompt: string; scope: string }>(passcode, "/api/ask", {
      method: "POST",
      body: JSON.stringify({ question, meetingId, copyOnly: true }),
    }),
  removeQuestion: (passcode: string, id: string) =>
    call<{ ok: true }>(passcode, `/api/ask?id=${encodeURIComponent(id)}`, { method: "DELETE" }),
  getGlossary: (passcode: string) => call<{ text: string }>(passcode, "/api/glossary").then((r) => r.text),
  saveGlossary: (passcode: string, text: string) =>
    call<{ text: string }>(passcode, "/api/glossary", { method: "PUT", body: JSON.stringify({ text }) }).then((r) => r.text),
};
