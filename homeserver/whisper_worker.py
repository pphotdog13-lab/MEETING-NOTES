#!/usr/bin/env python3
"""會議紀錄網站的本機語音辨識 worker（faster-whisper），跑在家裡的 homeserver。

定時向網站領「transcribe」工作 → 下載錄音檔 → 用本機 Whisper 辨識 → 回報進度 → 交回每一段的時間與文字。
不用 Workers AI 額度，也不經過任何雲端語音服務；錄音檔辨識完網站就會刪掉。

環境變數（可以放在 .env，systemd 用 EnvironmentFile 讀）：
  MEETING_NOTES_BASE     網站網址，例如 https://meeting-notes.xxx.workers.dev（和 claude-proxy 用的一樣）
  MEETING_NOTES_SECRET   跟網站的 JOB_RUNNER_SECRET 同一串（和 claude-proxy 用的一樣）
  WHISPER_MODEL          預設 large-v3-turbo；機器慢可以用 medium、small
  WHISPER_DEVICE         auto（有 NVIDIA 顯卡就用 cuda）／cpu／cuda
  WHISPER_COMPUTE_TYPE   預設 int8（CPU 最快）；cuda 可以用 float16
  WHISPER_THREADS        CPU 執行緒數，0 = 自動
  WHISPER_BEAM_SIZE      預設 5
  POLL_SECONDS           沒工作時多久問一次，預設 15

用法：python3 whisper_worker.py            一直跑
      python3 whisper_worker.py --once     只領一次（測試用）
"""

from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import time
import traceback
import urllib.error
import urllib.request

BASE = os.environ.get("MEETING_NOTES_BASE", "").rstrip("/")
SECRET = os.environ.get("MEETING_NOTES_SECRET", "")
MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")
THREADS = int(os.environ.get("WHISPER_THREADS", "0") or 0)
BEAM_SIZE = int(os.environ.get("WHISPER_BEAM_SIZE", "5") or 5)
POLL_SECONDS = float(os.environ.get("POLL_SECONDS", "15") or 15)
PROGRESS_EVERY = 20.0  # 秒；同時當作「還活著」，網站 20 分鐘沒消息會把工作放回佇列
RUNNER_ID = f"whisper@{socket.gethostname()}"


def log(msg: str) -> None:
    print(f"[whisper {time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Cancelled(Exception):
    """工作在網站上被取消、或被別台接手。"""


def request(method: str, path: str, body: dict | None = None, timeout: float = 60) -> tuple[int, bytes]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {SECRET}")
    req.add_header("x-runner-id", RUNNER_ID)
    req.add_header("User-Agent", "meeting-notes-whisper-worker")
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, res.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


# ---- Whisper ----

_model = None


def get_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel  # 第一次用到才載入（啟動比較快、--help 不需要套件）

        log(f"載入模型 {MODEL}（device={DEVICE}, compute_type={COMPUTE_TYPE}）…第一次會先下載")
        _model = WhisperModel(MODEL, device=DEVICE, compute_type=COMPUTE_TYPE, cpu_threads=THREADS)
    return _model


def to_traditional():
    """有裝 OpenCC 就把簡體轉成台灣繁體（Whisper 偶爾會輸出簡體）。"""
    try:
        from opencc import OpenCC

        cc = OpenCC("s2twp")

        def convert(text: str) -> str:
            out = cc.convert(text)
            # OpenCC 會把「台」轉成「臺」（台南→臺南），台灣日常多寫「台」：原文沒有「臺」就換回來
            return out if "臺" in text else out.replace("臺", "台")

        return convert
    except Exception:
        return None


def transcribe_file(path: str, spec: dict, on_progress) -> dict:
    model = get_model()
    language = spec.get("language") or None
    segments, info = model.transcribe(
        path,
        language=language,
        initial_prompt=spec.get("prompt") or None,
        beam_size=BEAM_SIZE,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
    )
    duration = float(info.duration or 0)
    convert = to_traditional() if (language or info.language) in ("zh", None) else None
    out = []
    last = time.monotonic()
    for seg in segments:
        text = seg.text.strip()
        if convert:
            text = convert(text)
        if text:
            out.append({"start": round(seg.start, 2), "end": round(seg.end, 2), "text": text})
        if time.monotonic() - last >= PROGRESS_EVERY:
            last = time.monotonic()
            on_progress(seg.end / duration if duration else 0)
    return {"segments": out, "duration": duration, "language": info.language}


# ---- 工作流程 ----


def report_progress(job_id: str, value: float) -> None:
    status, _ = request("POST", f"/api/jobs/{job_id}/progress", {"progress": round(min(max(value, 0), 0.99), 3)})
    if status == 409:
        raise Cancelled()


def download(job_id: str, spec: dict, folder: str) -> str:
    ext = os.path.splitext(spec.get("fileName") or "")[1] or ".audio"
    path = os.path.join(folder, "audio" + ext)
    with open(path, "wb") as f:
        for i in range(int(spec["parts"])):
            status, data = request("GET", f"/api/jobs/{job_id}/audio?part={i}", timeout=120)
            if status == 409:
                raise Cancelled()
            if status != 200:
                raise IOError(f"下載第 {i + 1} 塊失敗：HTTP {status} {data[:200]!r}")
            f.write(data)
    return path


def handle(job: dict) -> None:
    job_id = job["id"]
    spec = json.loads(job["prompt"])
    log(f"領到工作 {job_id}：{spec.get('fileName')}（{spec.get('size', 0) / 1024 / 1024:.1f} MB，第 {job.get('attempts')} 次）")
    started = time.monotonic()
    try:
        with tempfile.TemporaryDirectory(prefix="meeting-whisper-") as folder:
            try:
                path = download(job_id, spec, folder)
            except Cancelled:
                raise
            except Exception as e:  # 網路問題：放回佇列稍後再試
                request("POST", f"/api/jobs/{job_id}/result", {"error": str(e)[:400], "retry": True})
                log(f"下載失敗，稍後重試：{e}")
                return
            report_progress(job_id, 0.01)
            result = transcribe_file(path, spec, lambda p: report_progress(job_id, p))
    except Cancelled:
        log(f"工作 {job_id} 已在網站上取消，停止")
        return
    except Exception as e:
        traceback.print_exc()
        request("POST", f"/api/jobs/{job_id}/result", {"error": f"本機 Whisper 失敗：{e}"[:400], "retry": False})
        return
    if not result["segments"]:
        request("POST", f"/api/jobs/{job_id}/result", {"error": "沒有辨識到任何語音內容", "retry": False})
        return
    status, data = request("POST", f"/api/jobs/{job_id}/result", {"output": json.dumps(result, ensure_ascii=False)}, timeout=120)
    took = time.monotonic() - started
    log(
        f"完成 {job_id}：{len(result['segments'])} 段、音檔 {result['duration'] / 60:.1f} 分鐘、"
        f"花了 {took / 60:.1f} 分鐘（交回 HTTP {status}）"
    )
    if status != 200:
        log(f"交回結果失敗：{data[:300]!r}")


def tick() -> bool:
    """領一次工作；有做事回傳 True。"""
    status, data = request("GET", "/api/jobs/pending?worker=whisper")
    if status != 200:
        raise IOError(f"領工作失敗：HTTP {status} {data[:200]!r}")
    job = json.loads(data).get("job")
    if not job:
        return False
    handle(job)
    return True


def main() -> int:
    if not BASE or not SECRET:
        print("請設定 MEETING_NOTES_BASE 和 MEETING_NOTES_SECRET", file=sys.stderr)
        return 2
    if "--once" in sys.argv:
        tick()
        return 0
    log(f"開始：{BASE}，模型 {MODEL}，每 {POLL_SECONDS:g} 秒檢查一次")
    backoff = POLL_SECONDS
    while True:
        try:
            worked = tick()
            backoff = POLL_SECONDS
            if worked:
                continue  # 可能還有下一筆
        except Exception as e:
            log(f"{e}（{backoff:g} 秒後再試）")
            backoff = min(backoff * 2, 300)
        time.sleep(backoff)


if __name__ == "__main__":
    sys.exit(main())
