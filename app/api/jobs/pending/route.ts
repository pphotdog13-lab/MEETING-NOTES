import { claimNextJob, runnerAuthError } from "@/lib/jobs";

// GET /api/jobs/pending — homeserver（claude-proxy）領下一筆工作。
// 驗證：Authorization: Bearer ${JOB_RUNNER_SECRET}
// 回傳 { job: null } 或 { job: { id, kind, variant, prompt, attempts } }

export async function GET(request: Request) {
  const denied = runnerAuthError(request);
  if (denied) return denied;
  const runnerId = (request.headers.get("x-runner-id") ?? "homeserver").slice(0, 80);
  const job = await claimNextJob(runnerId);
  if (!job) return Response.json({ job: null });
  return Response.json({
    job: { id: job.id, kind: job.kind, variant: job.variant, prompt: job.prompt, attempts: job.attempts },
  });
}
