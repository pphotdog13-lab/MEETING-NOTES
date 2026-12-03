"use client";

import { useEffect, useRef, useState } from "react";
import { formatTimestamp, TARGET_SAMPLE_RATE } from "@/lib/audio-prep";
import { packetsToOggOpus } from "@/lib/device-opus";
import { LiveChunker } from "@/lib/live-chunker";
import { isWebBluetoothAvailable, PNoteDevice } from "@/lib/pnote-ble";
import { saveBlob } from "@/lib/download";
import { Commands, OpusPacketAssembler, type DeviceEvent, type DeviceFile } from "@/lib/pnote-protocol";

// 「🔵 錄音筆」：用藍牙直接連錄音筆，錄音時即時收音訊，每 chunkSeconds 秒交出一段去辨識（跟手機錄音同一套流程）。

type Conn = "idle" | "connecting" | "connected";
type Rec = "idle" | "recording" | "paused" | "stopped";

interface Props {
  disabled: boolean;
  /** 邊錄邊辨識每段的秒數 */
  chunkSeconds: number;
  onStart: () => void;
  onChunk: (pcm: Float32Array, startSeconds: number, index: number) => void;
  onMark: (seconds: number) => void;
  onStop: (durationSeconds: number, recording: Blob | null) => void;
  /** 從錄音筆下載的檔案（要轉逐字稿）。 */
  onFile: (file: File) => void;
  onError: (message: string) => void;
}

/** 錄音筆的 Opus：40 bytes／20 ms，每秒 2000 bytes。 */
const DEVICE_BYTES_PER_SECOND = 2000;
const LIST_IDLE_MS = 2500; // 清單封包停了這麼久就當作收完（以防錄音筆沒送結束封包）
const FILE_IDLE_MS = 10_000; // 下載中這麼久沒收到資料就收尾

function localFileName(name: string): string {
  return /\.opus$/i.test(name) ? name : `${name.replace(/\.?opus$/i, "")}.opus`;
}

/** 檔名裡的「2026-12-03_15-45-56」；找不到就用整個檔名排序。 */
function recordedAt(name: string): string {
  return name.match(/20\d{2}-?\d{2}-?\d{2}[_ -]?\d{2}-?\d{2}-?\d{2}/)?.[0].replace(/\D/g, "") ?? name;
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

interface Decoder {
  decodeFrames: (frames: Uint8Array[]) => { channelData: Float32Array[]; samplesDecoded: number };
  free: () => void;
}

/** 寫進除錯紀錄，用來確認使用者開的是不是最新版網頁。 */
const PANEL_VERSION = "2026-12-03b";

const hex = (b: Uint8Array) => Array.from(b.subarray(0, 24), (x) => x.toString(16).padStart(2, "0")).join(" ") + (b.length > 24 ? ` …(${b.length})` : "");

export default function DevicePanel({ disabled, chunkSeconds, onStart, onChunk, onMark, onStop, onFile, onError }: Props) {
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
  const [deviceName, setDeviceName] = useState("");
  const [lowPower, setLowPower] = useState<number | null>(null);
  const [files, setFiles] = useState<DeviceFile[] | null>(null);
  const [listing, setListing] = useState(false);
  const [fileDl, setFileDl] = useState<{ name: string; size: number; received: number } | null>(null);
  // 檔案清單與下載的進行狀態（通知事件裡要讀最新值，所以放 ref）
  const fx = useRef({
    listing: false,
    files: [] as DeviceFile[],
    listTimer: null as ReturnType<typeof setTimeout> | null,
    active: false,
    name: "",
    size: 0,
    then: "transcribe" as "transcribe" | "save",
    chunks: [] as Uint8Array[],
    received: 0,
    idleTimer: null as ReturnType<typeof setTimeout> | null,
    lastUi: 0, // 收到的資料包數，用來節流畫面更新
  });

  const dev = useRef<PNoteDevice | null>(null);
  const r = useRef({
    recording: false,
    paused: false,
    decoder: null as Decoder | null,
    assembler: new OpusPacketAssembler(),
    all: [] as Uint8Array[],
    chunker: null as LiveChunker | null,
    /** 收到的藍牙音訊封包數（除錯用，不管有沒有在錄） */
    frames: 0,
    /** 等音訊的補救計時器 */
    nudge: [] as ReturnType<typeof setTimeout>[],
  });
  const callbacks = useRef({ onStart, onChunk, onMark, onStop, onFile, onError });
  useEffect(() => {
    callbacks.current = { onStart, onChunk, onMark, onStop, onFile, onError };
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

  /** 收到的封包馬上解碼，交給切段器；滿一段（在安靜處切開）就送去辨識。 */
  function decodePackets(packets: Uint8Array[]) {
    const s = r.current;
    if (!s.decoder || !s.chunker || packets.length === 0) return;
    const { channelData, samplesDecoded } = s.decoder.decodeFrames(packets);
    s.chunker.push(channelData[0].slice(0, samplesDecoded));
  }

  function handleEvent(e: DeviceEvent) {
    const s = r.current;
    switch (e.kind) {
      case "audio": {
        s.frames++;
        if (s.frames === 1) addLog(`← 第一個音訊封包 ${hex(e.data)}${s.recording ? "" : "（還沒開始錄，先略過）"}`);
        else if (s.frames % 500 === 0) addLog(`← 音訊封包累計 ${s.frames} 個`);
        if (!s.recording || s.paused) return;
        const packets = s.assembler.push(e.data);
        s.all.push(...packets);
        if (packets.length) setNoAudio(false);
        decodePackets(packets);
        return;
      }
      case "battery":
        setBattery(e.charging ? "充電中" : `${e.percent}%`);
        break;
      case "deviceState":
        setDeviceBusy(e.recording);
        addLog(`← 錄音狀態 = ${e.value}`);
        return;
      case "lowPower":
        setLowPower(e.value);
        addLog(`← 低功耗錄音模式 = ${e.value}`);
        return;
      case "fileList": {
        const f = fx.current;
        if (!f.listing) break;
        f.files.push(...e.files);
        if (f.listTimer) clearTimeout(f.listTimer);
        f.listTimer = setTimeout(finishList, LIST_IDLE_MS);
        break;
      }
      case "fileListEnd":
        finishList();
        break;
      case "fileData": {
        const f = fx.current;
        if (!f.active) return;
        f.chunks.push(e.data.slice());
        f.received += e.data.length;
        if (f.idleTimer) clearTimeout(f.idleTimer);
        f.idleTimer = setTimeout(() => finishDownload("idle"), FILE_IDLE_MS);
        // 每 16 包更新一次畫面就夠了
        if (++f.lastUi % 16 === 1) {
          setFileDl({ name: f.name, size: f.size, received: f.received });
        }
        return; // 資料封包很多，不寫進除錯紀錄
      }
      case "fileEnd":
        addLog(`← fileEnd status=${e.status}（收到 ${fx.current.received} bytes）`);
        finishDownload("end");
        return;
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
        (e.kind === "battery" ? ` ${e.percent}%` : "") +
        (e.kind === "fileList" ? ` ${e.files.map((f) => `${f.name}(t=${f.time},s=${f.size})`).join(", ")}` : "") +
        (e.kind === "fileStart" ? ` ${e.name}` : ""),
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
        const bulk = (bytes[6] === 1 && bytes[7] === 1) || (bytes[6] === 2 && bytes[7] === 4);
        if (dir === "out" || !bulk) addLog(`${dir === "out" ? "→" : "←"} ${hex(bytes)}`);
      },
    });
    dev.current = d;
    try {
      await d.connect(showAll);
      setConn("connected");
      setDeviceName(d.name);
      addLog(`已連線：${d.name}（網頁版本 ${PANEL_VERSION}）`);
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
      clearNudges();
      r.current = {
        frames: r.current.frames,
        nudge: [],
        recording: true,
        paused: false,
        decoder,
        assembler: new OpusPacketAssembler(),
        all: [],
        chunker: new LiveChunker(chunkSeconds, (pcm, start, index) => callbacks.current.onChunk(pcm, start, index)),
      };
      setDownload(null);
      setElapsed(0);
      setMarks(0);
      setNoAudio(false);
      if (fromButton) await d.send([0x03, 0x02, 0x01]);
      else await d.startRecord();
      callbacks.current.onStart();
      setRec("recording");
      scheduleNudges(fromButton);
    } catch (err) {
      r.current.recording = false;
      callbacks.current.onError(`無法開始錄音：${(err as Error).message}`);
    }
  }

  /**
   * 有些情況錄音筆開始錄了卻不把聲音傳過來（例如用錄音筆按鍵開始、或連線前就在錄）。
   * 原廠 App 在收到「錄音時間」(03 16) 後才開始轉送音訊，所以沒收到聲音時：
   * 2.5 秒後問一次錄音時間 (03 15)；5 秒後還是沒有，再送一次「開始錄音」(01 00)，這是確定有聲音的做法。
   */
  function scheduleNudges(fromButton: boolean) {
    const s = r.current;
    const silent = () => s.recording && !s.paused && s.all.length === 0 && dev.current;
    s.nudge.push(
      setTimeout(() => {
        if (!silent()) return;
        addLog("還沒收到聲音 → 問錄音時間");
        void dev.current?.send([0x03, 0x15]).catch(() => {});
      }, 2500),
      setTimeout(() => {
        if (!silent()) return;
        addLog(fromButton ? "還是沒有聲音 → 改由網頁送「開始錄音」" : "還是沒有聲音 → 再送一次「開始錄音」");
        void dev.current?.startRecord().catch(() => {});
      }, 5000),
    );
  }

  function clearNudges() {
    for (const t of r.current.nudge) clearTimeout(t);
    r.current.nudge = [];
  }

  /** 切換低功耗錄音模式（這個模式可能讓錄音筆不即時傳聲音），切完再查一次確認。 */
  async function toggleLowPower() {
    const d = dev.current;
    if (!d || lowPower === null) return;
    const next = lowPower === 0 ? 1 : 0;
    addLog(`手動：低功耗錄音模式 ${lowPower} → ${next}`);
    try {
      await d.send(Commands.setLowPowerMode(next));
      await d.send(Commands.getLowPowerMode());
    } catch (err) {
      callbacks.current.onError(`送不出去：${(err as Error).message}`);
    }
  }

  /** 使用者手動要求：再送一次開始錄音（不重設已收到的音訊） */
  function retryAudio() {
    addLog("手動：再送一次「開始錄音」");
    setNoAudio(false);
    void dev.current?.startRecord().catch((err) => callbacks.current.onError(`送不出去：${(err as Error).message}`));
    r.current.nudge.push(setTimeout(() => setNoAudio(r.current.recording && r.current.all.length === 0), 6000));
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
    clearNudges();
    s.recording = false;
    s.chunker?.flush();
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

  // ---- 錄音筆裡的檔案 ----

  async function listFiles() {
    const d = dev.current;
    if (!d) return;
    const f = fx.current;
    f.listing = true;
    f.files = [];
    setListing(true);
    if (f.listTimer) clearTimeout(f.listTimer);
    f.listTimer = setTimeout(finishList, 8000); // 完全沒回應
    try {
      await d.listFiles();
    } catch (err) {
      f.listing = false;
      setListing(false);
      callbacks.current.onError(`讀不到錄音筆的檔案清單：${(err as Error).message}`);
    }
  }

  function finishList() {
    const f = fx.current;
    if (!f.listing) return;
    f.listing = false;
    if (f.listTimer) clearTimeout(f.listTimer);
    // 同一個檔名只留一筆；依檔名裡的錄音時間排，最新的在上面（不管開頭是 note 還是 call）
    const unique = [...new Map(f.files.map((x) => [x.name, x])).values()];
    setFiles(unique.sort((a, b) => recordedAt(b.name).localeCompare(recordedAt(a.name))));
    setListing(false);
  }

  async function downloadFile(file: DeviceFile, then: "transcribe" | "save") {
    const d = dev.current;
    const f = fx.current;
    if (!d || f.active) return;
    Object.assign(f, { active: true, name: file.name, size: file.size, then, chunks: [], received: 0, lastUi: 0 });
    setFileDl({ name: file.name, size: file.size, received: 0 });
    if (f.idleTimer) clearTimeout(f.idleTimer);
    f.idleTimer = setTimeout(() => finishDownload("idle"), FILE_IDLE_MS);
    try {
      await d.downloadFile(file.name, 0);
    } catch (err) {
      f.active = false;
      setFileDl(null);
      callbacks.current.onError(`下載失敗：${(err as Error).message}`);
    }
  }

  async function cancelDownload() {
    const f = fx.current;
    f.active = false;
    if (f.idleTimer) clearTimeout(f.idleTimer);
    setFileDl(null);
    await dev.current?.stopDownload().catch(() => {});
  }

  function finishDownload(reason: "end" | "idle") {
    const f = fx.current;
    if (!f.active) return;
    f.active = false;
    if (f.idleTimer) clearTimeout(f.idleTimer);
    setFileDl(null);
    if (f.received === 0) {
      callbacks.current.onError("錄音筆沒有傳檔案過來。請打開下面的「除錯紀錄」，按「複製」貼給開發者。");
      return;
    }
    if (reason === "idle") {
      void dev.current?.stopDownload().catch(() => {});
      if (f.size > 0 && f.received < f.size * 0.95) {
        callbacks.current.onError(
          `檔案沒有傳完（${formatSize(f.received)} / ${formatSize(f.size)}），先用已收到的部分。可以再下載一次試試。`,
        );
      }
    }
    const bytes = new Uint8Array(f.received);
    let off = 0;
    for (const c of f.chunks) {
      bytes.set(c, off);
      off += c.length;
    }
    f.chunks = [];
    addLog(`下載完成：${f.name}，${bytes.length} bytes（${reason === "end" ? "錄音筆通知結束" : "閒置收尾"}）`);
    const file = new File([bytes], localFileName(f.name), { type: "audio/ogg" });
    if (f.then === "save") saveBlob(file, file.name);
    else callbacks.current.onFile(file);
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
              🔵 {deviceName}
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
        <p className="text-xs text-muted">錄音筆可能已經在錄音。要邊錄邊出逐字稿，建議用網頁的「開始錄音」；如果錄音筆正在錄，先在錄音筆上按停止。錄音筆自己錄的檔案可以用下面的「讀取檔案清單」下載後轉文字。</p>
      )}
      {conn !== "connected" && rec !== "stopped" && (
        <p className="text-xs text-muted">
          先打開錄音筆、讓它在附近；按「連接錄音筆」後在瀏覽器的視窗裡選它。需要電腦或 Android 的 Chrome／Edge。
        </p>
      )}
      {active && (
        <p className="text-xs text-muted">
          錄音中：錄音筆的聲音會即時傳到這裡，約每 {chunkSeconds} 秒自動辨識一次。也可以直接按錄音筆上的按鍵暫停／停止。
        </p>
      )}
      {noAudio && (
        <p className="text-sm text-danger">
          已經開始錄音，但還沒收到錄音筆傳來的聲音。
          <button onClick={retryAudio} className="ml-1 underline">
            再要求一次
          </button>
          <br />
          <span className="text-xs">
            還是不行的話：在錄音筆上按停止 → 按這裡的「停止」→ 再按網頁的「開始錄音」（不要用錄音筆的按鍵開始）。
            錄音筆自己錄好的檔案也可以用下面的「讀取檔案清單」下載。仍然不行請打開「除錯紀錄」按「複製」貼給開發者。
          </span>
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

      {conn === "connected" && !active && (
        <div className="space-y-2 border-t border-border pt-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">📂 錄音筆裡的檔案</span>
            <button
              onClick={listFiles}
              disabled={listing || !!fileDl}
              className="rounded-md border border-border px-3 py-1 disabled:opacity-40"
            >
              {listing ? "讀取中…" : files ? "重新整理" : "讀取檔案清單"}
            </button>
          </div>
          {fileDl && (
            <div className="space-y-1">
              <p className="text-xs">
                下載中：{fileDl.name}　{formatSize(fileDl.received)}
                {fileDl.size > 0 && ` / ${formatSize(fileDl.size)}`}
                <button onClick={cancelDownload} className="ml-2 underline">
                  取消
                </button>
              </p>
              {fileDl.size > 0 && (
                <div className="h-2 overflow-hidden rounded bg-background">
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${Math.min(100, (fileDl.received / fileDl.size) * 100)}%` }}
                  />
                </div>
              )}
              <p className="text-xs text-muted">藍牙傳輸比較慢，1 小時的錄音約 7 MB，可能要幾分鐘；請讓錄音筆靠近、別關掉這頁。</p>
            </div>
          )}
          {files && files.length === 0 && <p className="text-xs text-muted">錄音筆裡沒有檔案（或讀不到清單，可以看除錯紀錄）。</p>}
          {files && files.length > 0 && (
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border">
              {files.map((f) => (
                <li key={f.name} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="min-w-0 flex-1 break-all font-mono text-xs">{f.name}</span>
                  {f.size > 0 && (
                    <span className="text-xs text-muted">
                      {formatSize(f.size)}・約 {formatTimestamp(f.size / DEVICE_BYTES_PER_SECOND)}
                    </span>
                  )}
                  <button
                    onClick={() => downloadFile(f, "transcribe")}
                    disabled={disabled || !!fileDl}
                    className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-accent-fg disabled:opacity-40"
                  >
                    轉逐字稿
                  </button>
                  <button
                    onClick={() => downloadFile(f, "save")}
                    disabled={!!fileDl}
                    className="rounded-md border border-border px-2.5 py-1 text-xs disabled:opacity-40"
                  >
                    存到這台裝置
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <details open={showLog} onToggle={(e) => setShowLog((e.target as HTMLDetailsElement).open)} className="text-xs">
        <summary className="cursor-pointer text-muted">除錯紀錄（{log.length}）</summary>
        <div className="mt-2 flex gap-2">
          <button onClick={() => navigator.clipboard.writeText(log.join("\n"))} className="rounded border border-border px-2 py-0.5">
            複製
          </button>
          <span className="text-muted">已收到音訊 {Math.round(elapsed / 0.02)} 包</span>
        </div>
        {conn === "connected" && lowPower !== null && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-muted">低功耗錄音模式：{lowPower}</span>
            <button onClick={() => void toggleLowPower()} disabled={active} className="rounded border border-border px-2 py-0.5 disabled:opacity-40">
              改成 {lowPower === 0 ? 1 : 0}
            </button>
            <span className="text-muted">（收不到即時聲音時試試看，切完要重新按「開始錄音」）</span>
          </div>
        )}
        <pre className="mt-2 max-h-48 overflow-auto rounded bg-background p-2 font-mono text-[11px] leading-snug">{log.join("\n")}</pre>
      </details>
    </div>
  );
}
