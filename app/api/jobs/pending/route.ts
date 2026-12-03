import { claimNextJob, runnerAuthError } from "@/lib/jobs";

// GET /api/jobs/pending — homeserver 領下一筆工作。
// ?worker=whisper：本機 Whisper（homeserver/whisper_worker.py），只領 transcribe；不帶就是 claude-proxy。
// 驗證：Authorization: Bearer ${JOB_RUNNER_SECRET}
// 回傳 { job: null } 或 { job: { id, kind, variant, prompt, attempts } }

export async function GET(request: Request) {
  const denied = runnerAuthError(request);
  if (denied) return denied;
  const runnerId = (request.headers.get("x-runner-id") ?? "homeserver").slice(0, 80);
  const worker = new URL(request.url).searchParams.get("worker") === "whisper" ? "whisper" : "claude";
  const job = await claimNextJob(runnerId, worker);
  if (!job) return Response.json({ job: null });
  return Response.json({
    job: { id: job.id, kind: job.kind, variant: job.variant, prompt: job.prompt, attempts: job.attempts },
  });
}
