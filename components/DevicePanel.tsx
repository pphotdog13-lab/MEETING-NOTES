"use client";

import { useEffect, useRef, useState } from "react";
import { formatTimestamp, TARGET_SAMPLE_RATE } from "@/lib/audio-prep";
import { packetsToOggOpus } from "@/lib/device-opus";
import { LIVE_CHUNK_SECONDS } from "@/lib/mic-recorder";
import { isWebBluetoothAvailable, PNoteDevice } from "@/lib/pnote-ble";
import { OpusPacketAssembler, type DeviceEvent } from "@/lib/pnote-protocol";

// 「🔵 錄音筆」：用藍牙直接連錄音筆，錄音時即時收音訊，每 60 秒交出一段去辨識（跟手機錄音同一套流程）。

type Conn = "idle" | "connecting" | "connected";
type Rec = "idle" | "recording" | "paused" | "stopped";

interface Props {
  disabled: boolean;
  onStart: () => void;
  onChunk: (pcm: Float32Array, startSeconds: number, index: number) => void;
  onMark: (seconds: number) => void;
  onStop: (durationSeconds: number, recording: Blob | null) => void;
  onError: (message: string) => void;
}

interface Decoder {
  decodeFrames: (frames: Uint8Array[]) => { channelData: Float32Array[]; samplesDecoded: number };
  free: () => void;
}

const hex = (b: Uint8Array) => Array.from(b.subarray(0, 24), (x) => x.toString(16).padStart(2, "0")).join(" ") + (b.length > 24 ? ` …(${b.length})` : "");

export default function DevicePanel({ disabled, onStart, onChunk, onMark, onStop, onError }: Props) {
  const [supported, setSupported] = useState(true);
  const [conn, setConn] = useState<Conn>("idle");
  const [rec, setRec] = useState<Rec>("idle");
  const [battery, setBattery] = useState<string>("");
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [marks, setMarks] = useState(0);
  const [noAudio, setNoAudio] = useState(false);
  const [download, setDownload] = useState<{ url: string; name: string } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [showLog, setShowLog] = useState(false);

  const dev = useRef<PNoteDevice | null>(null);
  const r = useRef({
    recording: false,
    paused: false,
    decoder: null as Decoder | null,
    assembler: new OpusPacketAssembler(),
    all: [] as Uint8Array[],
    pending: [] as Uint8Array[],
    chunkIndex: 0,
    emittedSeconds: 0,
  });
  const callbacks = useRef({ onStart, onChunk, onMark, onStop, onError });
  useEffect(() => {
    callbacks.current = { onStart, onChunk, onMark, onStop, onError };
  });

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 只能在瀏覽器端判斷
    setSupported(isWebBluetoothAvailable());
    return () => void dev.current?.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (download) URL.revokeObjectURL(download.url);
    },
    [download],
  );

  // 計時：以收到的音訊長度為準（每包 20 ms）
  useEffect(() => {
    if (rec !== "recording" && rec !== "paused") return;
    const t = setInterval(() => setElapsed(r.current.all.length * 0.02), 500);
    return () => clearInterval(t);
  }, [rec]);

  // 開始錄音 8 秒後還沒收到任何音訊，就提示（協定是從 SDK 反推的，可能有型號差異）
  useEffect(() => {
    if (rec !== "recording") return;
    const t = setTimeout(() => setNoAudio(r.current.all.length === 0), 8000);
    return () => clearTimeout(t);
  }, [rec]);

  function addLog(line: string) {
    setLog((l) => [...l.slice(-59), `${new Date().toLocaleTimeString()} ${line}`]);
  }

  function flushChunk() {
    const s = r.current;
    if (!s.decoder || s.pending.length === 0) return;
    const { channelData, samplesDecoded } = s.decoder.decodeFrames(s.pending);
    s.pending = [];
    const pcm = channelData[0].slice(0, samplesDecoded);
    if (pcm.length === 0) return;
    callbacks.current.onChunk(pcm, s.emittedSeconds, s.chunkIndex++);
    s.emittedSeconds += pcm.length / TARGET_SAMPLE_RATE;
  }

  function handleEvent(e: DeviceEvent) {
    const s = r.current;
    switch (e.kind) {
      case "audio": {
        if (!s.recording || s.paused) return;
        const packets = s.assembler.push(e.data);
        s.all.push(...packets);
        s.pending.push(...packets);
        if (packets.length) setNoAudio(false);
        if (s.pending.length * 0.02 >= LIVE_CHUNK_SECONDS) flushChunk();
        return;
      }
      case "battery":
        setBattery(e.charging ? "充電中" : `${e.percent}%`);
        break;
      case "deviceState":
        setDeviceBusy(e.recording);
        break;
      case "button":
        // 錄音筆上的按鍵：App 要回覆同意，錄音筆才會動作。
        if (e.action === "start" && !s.recording) void start(true);
        if (e.action === "stop" && s.recording) void stop(true);
        if (e.action === "pause" && s.recording && !s.paused) void togglePause(true);
        if (e.action === "continue" && s.recording && s.paused) void togglePause(true);
        break;
    }
    addLog(
      `← ${e.kind}` +
        (e.kind === "unknown" ? ` type=${e.type} cmd=${e.cmd} ${hex(e.data)}` : "") +
        (e.kind === "recordFile" ? ` ${e.name}` : "") +
        (e.kind === "battery" ? ` ${e.percent}%` : ""),
    );
  }

  async function connect(showAll = false) {
    setConn("connecting");
    const d = new PNoteDevice({
      onEvent: handleEvent,
      onDisconnect: () => {
        setConn("idle");
        addLog("斷線");
        if (r.current.recording) {
          callbacks.current.onError("錄音筆斷線了，已停止錄音（已收到的部分會保留）。");
          void finish();
        }
      },
      onLog: (dir, bytes) => {
        if (dir === "out" || bytes[6] !== 1 || bytes[7] !== 1) addLog(`${dir === "out" ? "→" : "←"} ${hex(bytes)}`);
      },
    });
    dev.current = d;
    try {
      await d.connect(showAll);
      setConn("connected");
      addLog(`已連線：${d.name}`);
    } catch (err) {
      setConn("idle");
      dev.current = null;
      const e = err as Error;
      if (e.name === "NotFoundError") return; // 使用者取消選擇
      callbacks.current.onError(`連不上錄音筆：${e.message}`);
      addLog(`錯誤：${e.name} ${e.message}`);
    }
  }

  async function start(fromButton = false) {
    const d = dev.current;
    if (!d) return;
    try {
      const { OpusDecoder } = await import("opus-decoder");
      const decoder = new OpusDecoder({ channels: 1, sampleRate: TARGET_SAMPLE_RATE, preSkip: 0 });
      await decoder.ready;
      r.current = {
        recording: true,
        paused: false,
        decoder,
        assembler: new OpusPacketAssembler(),
        all: [],
        pending: [],
        chunkIndex: 0,
        emittedSeconds: 0,
      };
      setDownload(null);
      setElapsed(0);
      setMarks(0);
      setNoAudio(false);
      if (fromButton) await d.send([0x03, 0x02, 0x01]);
      else await d.startRecord();
      callbacks.current.onStart();
      setRec("recording");
    } catch (err) {
      r.current.recording = false;
      callbacks.current.onError(`無法開始錄音：${(err as Error).message}`);
    }
  }

  async function togglePause(fromButton = false) {
    const d = dev.current;
    const s = r.current;
    if (!d) return;
    if (s.paused) {
      await (fromButton ? d.send([0x03, 0x08, 0x01]) : d.continueRecord());
      s.paused = false;
      setRec("recording");
    } else {
      await (fromButton ? d.send([0x03, 0x06, 0x01]) : d.pauseRecord());
      s.paused = true;
      setRec("paused");
    }
  }

  async function stop(fromButton = false) {
    const d = dev.current;
    try {
      await (fromButton ? d?.send([0x03, 0x04, 0x01]) : d?.stopRecord());
    } catch {
      /* 斷線時送不出去也沒關係 */
    }
    // 停止後錄音筆可能還會送最後幾包，稍等一下再收尾。
    setTimeout(() => void finish(), 800);
  }

  async function finish() {
    const s = r.current;
    if (!s.recording) return;
    s.recording = false;
    flushChunk();
    s.decoder?.free();
    s.decoder = null;
    const duration = s.all.length * 0.02;
    let recording: Blob | null = null;
    if (s.all.length > 0) {
      recording = new Blob([packetsToOggOpus(s.all).buffer as ArrayBuffer], { type: "audio/ogg" });
      const stamp = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
      setDownload({ url: URL.createObjectURL(recording), name: `錄音筆-${stamp}.ogg` });
    }
    setElapsed(duration);
    setRec("stopped");
    callbacks.current.onStop(duration, recording);
  }

  if (!supported) {
    return (
      <div className="rounded-lg border border-border px-4 py-5 text-sm text-muted">
        這個瀏覽器不支援藍牙連線。請用電腦或 Android 的 <b>Chrome</b> 或 <b>Edge</b> 開啟；iPhone／iPad 的瀏覽器都不支援，請改用「上傳錄音檔」或「直接錄音」。
      </div>
    );
  }

  const active = rec === "recording" || rec === "paused";

  return (
    <div className="space-y-3 rounded-lg border border-border px-4 py-5">
      <div className="flex flex-wrap items-center gap-3">
        {conn !== "connected" ? (
          <>
            <button
              onClick={() => connect(false)}
              disabled={disabled || conn === "connecting"}
              className="rounded-full bg-accent px-5 py-2.5 font-medium text-accent-fg disabled:opacity-40"
            >
              {conn === "connecting" ? "連線中…" : "🔵 連接錄音筆"}
            </button>
            <button
              onClick={() => connect(true)}
              disabled={disabled || conn === "connecting"}
              className="text-xs text-muted underline"
            >
              清單裡找不到？列出所有藍牙裝置
            </button>
          </>
        ) : (
          <>
            <span className="text-sm">
              🔵 {dev.current?.name}
              {battery && <span className="ml-2 text-muted">電量 {battery}</span>}
            </span>
            {!active ? (
              <button
                onClick={() => start()}
                disabled={disabled}
                className="flex items-center gap-2 rounded-full bg-danger px-5 py-2.5 font-medium text-white disabled:opacity-40"
              >
                <span className="inline-block h-3 w-3 rounded-full bg-white" />
                {rec === "stopped" ? "再錄一段" : "開始錄音"}
              </button>
            ) : (
              <>
                <button onClick={() => togglePause()} className="rounded-full border border-border px-5 py-2.5 font-medium">
                  {rec === "paused" ? "▶ 繼續" : "❚❚ 暫停"}
                </button>
                <button onClick={() => stop()} className="rounded-full bg-foreground px-5 py-2.5 font-medium text-background">
                  ■ 停止
                </button>
                <button
                  onClick={() => {
                    callbacks.current.onMark(r.current.all.length * 0.02);
                    setMarks((n) => n + 1);
                  }}
                  disabled={rec === "paused"}
                  className="rounded-full border border-border px-4 py-2.5 font-medium disabled:opacity-40"
                >
                  ⭐ 標記這一刻{marks > 0 ? `（${marks}）` : ""}
                </button>
              </>
            )}
            {(active || rec === "stopped") && <span className="font-mono text-lg tabular-nums">{formatTimestamp(elapsed)}</span>}
            {!active && (
              <button onClick={() => dev.current?.disconnect()} className="text-xs text-muted underline">
                中斷連線
              </button>
            )}
          </>
        )}
      </div>

      {conn === "connected" && deviceBusy && !active && (
        <p className="text-xs text-muted">錄音筆目前正在錄音（用按鍵開始的）。按「開始錄音」會由網頁接手，或在錄音筆上停止後再開始。</p>
      )}
      {conn !== "connected" && rec !== "stopped" && (
        <p className="text-xs text-muted">
          先打開錄音筆、讓它在附近；按「連接錄音筆」後在瀏覽器的視窗裡選它。需要電腦或 Android 的 Chrome／Edge。
        </p>
      )}
      {active && (
        <p className="text-xs text-muted">錄音中：錄音筆的聲音會即時傳到這裡，每 1 分鐘自動辨識一次。也可以直接按錄音筆上的按鍵暫停／停止。</p>
      )}
      {noAudio && (
        <p className="text-sm text-danger">
          已經開始錄音，但還沒收到錄音筆傳來的聲音。請打開下面的「除錯紀錄」，按「複製」貼給開發者。
        </p>
      )}
      {rec === "stopped" && download && (
        <p className="text-sm">
          <a href={download.url} download={download.name} className="text-accent underline">
            下載這段錄音
          </a>
          <span className="ml-2 text-xs text-muted">錄音筆本身也會存一份在 D 槽。</span>
        </p>
      )}

      <details open={showLog} onToggle={(e) => setShowLog((e.target as HTMLDetailsElement).open)} className="text-xs">
        <summary className="cursor-pointer text-muted">除錯紀錄（{log.length}）</summary>
        <div className="mt-2 flex gap-2">
          <button onClick={() => navigator.clipboard.writeText(log.join("\n"))} className="rounded border border-border px-2 py-0.5">
            複製
          </button>
          <span className="text-muted">已收到音訊 {r.current.all.length} 包</span>
        </div>
        <pre className="mt-2 max-h-48 overflow-auto rounded bg-background p-2 font-mono text-[11px] leading-snug">{log.join("\n")}</pre>
      </details>
    </div>
  );
}
