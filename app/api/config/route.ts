import { checkPasscode } from "@/lib/auth";
import { runnerLastSeen } from "@/lib/jobs";

// 告訴網頁 homeserver 自動處理是否可用、最近一次上線時間。
export async function GET(request: Request) {
  const denied = checkPasscode(request);
  if (denied) return denied;
  const enabled = Boolean(process.env.JOB_RUNNER_SECRET);
  return Response.json({
    homeserver: {
      enabled,
      lastSeenAt: enabled ? await runnerLastSeen("claude") : null,
      // 本機 Whisper worker（homeserver/whisper_worker.py）
      whisperLastSeenAt: enabled ? await runnerLastSeen("whisper") : null,
    },
  });
}
