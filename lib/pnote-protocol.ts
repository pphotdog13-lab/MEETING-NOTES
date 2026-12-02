// 錄音筆（PNote）藍牙協定：組指令封包、解析回應。純計算，不碰藍牙，方便測試。
// 從官方 Android SDK（pnote_*.aar）反推，詳見 docs/pnote-ble-protocol.md。
//
// 封包：[0x5A][序號][CRC 低][CRC 高][長度 低][長度 高][類別][指令][資料…]
//   長度 = 「類別 + 指令 + 資料」的 byte 數
//   CRC  = CRC16-XMODEM（多項式 0x1021、初始值 0），計算範圍是「長度 2 bytes + 類別 + 指令 + 資料」

export const PNOTE_SERVICE = "0000ae20-0000-1000-8000-00805f9b34fb";
export const PNOTE_WRITE = "0000ae21-0000-1000-8000-00805f9b34fb";
export const PNOTE_NOTIFY = "0000ae22-0000-1000-8000-00805f9b34fb";
export const PNOTE_NOTIFY_RECORD = "0000ae23-0000-1000-8000-00805f9b34fb";

const HEADER = 0x5a;

/** 資料類別（封包第 6 個 byte）。 */
export const DataType = { CONTROL: 0, PCM: 1, FILE: 2, BUTTON: 3, OTA: 4 } as const;

/** 指令內容（類別 + 指令 + 參數），交給 buildFrame 包成封包。 */
export const Commands = {
  getBattery: () => [0x00, 0x03],
  getVersion: () => [0x00, 0x0a],
  getSn: () => [0x00, 0x0c],
  getStorage: () => [0x00, 0x01],
  /** 1 = App 在前景、2 = App 在背景（官方文件要求連線後要送）。 */
  appShowState: (state: 1 | 2) => [0x00, 0x12, state],
  getDeviceState: () => [0x03, 0x13],
  getRecordTime: () => [0x03, 0x15],
  startRecord: () => [0x01, 0x00],
  stopRecord: () => [0x01, 0x02],
  pauseRecord: () => [0x01, 0x03, 0x01],
  continueRecord: () => [0x01, 0x03, 0x00],
  /** 錄音筆按鍵請求後，App 回覆「同意」：開始 / 停止 / 暫停 / 繼續。 */
  buttonStartAck: () => [0x03, 0x02, 0x01],
  buttonStopAck: () => [0x03, 0x04, 0x01],
  buttonPauseAck: () => [0x03, 0x06, 0x01],
  buttonContinueAck: () => [0x03, 0x08, 0x01],
  /** 同步時間：[00 00][年 低][年 高][月][日][時][分][秒]（送這個時序號歸零）。 */
  syncTime: (d: Date) => {
    const y = d.getFullYear();
    return [0x00, 0x00, y & 0xff, (y >> 8) & 0xff, d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()];
  },
} as const;

export function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const b of bytes) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

export function buildFrame(payload: number[] | Uint8Array, seq: number): Uint8Array {
  const body = Uint8Array.from(payload);
  const frame = new Uint8Array(6 + body.length);
  frame[0] = HEADER;
  frame[1] = seq & 0xff;
  frame[4] = body.length & 0xff;
  frame[5] = (body.length >> 8) & 0xff;
  const crcInput = new Uint8Array(2 + body.length);
  crcInput[0] = frame[4];
  crcInput[1] = frame[5];
  crcInput.set(body, 2);
  const crc = crc16Xmodem(crcInput);
  frame[2] = crc & 0xff;
  frame[3] = (crc >> 8) & 0xff;
  frame.set(body, 6);
  return frame;
}

export interface ParsedFrame {
  type: number;
  cmd: number;
  /** 第 8 個 byte 之後的資料。 */
  data: Uint8Array;
  crcOk: boolean;
}

/** 解析一筆通知（錄音筆每次通知就是一個完整封包）。不是本協定的封包回傳 null。 */
export function parseFrame(bytes: Uint8Array): ParsedFrame | null {
  if (bytes.length < 8 || bytes[0] !== HEADER) return null;
  const len = bytes[4] | (bytes[5] << 8);
  const body = bytes.subarray(6, 6 + len);
  const crcInput = new Uint8Array(2 + body.length);
  crcInput[0] = bytes[4];
  crcInput[1] = bytes[5];
  crcInput.set(body, 2);
  const crc = bytes[2] | (bytes[3] << 8);
  return { type: bytes[6], cmd: bytes[7], data: bytes.subarray(8, 6 + len), crcOk: crc === crc16Xmodem(crcInput) };
}

export type DeviceEvent =
  | { kind: "audio"; data: Uint8Array }
  | { kind: "recordFile"; name: string }
  | { kind: "battery"; percent: number; charging: boolean }
  | { kind: "deviceState"; recording: boolean }
  | { kind: "recordTime"; seconds: number }
  | { kind: "button"; action: "start" | "stop" | "pause" | "continue" }
  | { kind: "version"; version: string }
  | { kind: "sn"; sn: string }
  | { kind: "unknown"; type: number; cmd: number; data: Uint8Array };

const decoder = new TextDecoder();
const text = (d: Uint8Array) => decoder.decode(d).replace(/\0+$/, "").trim();

/** 把回應封包翻成事件（對照 SDK 的 WindBluetoothService.handlerInstruct）。 */
export function interpretFrame(f: ParsedFrame): DeviceEvent {
  if (f.type === DataType.PCM && f.cmd === 1) return { kind: "audio", data: f.data };
  if (f.type === DataType.PCM && f.cmd === 0) return { kind: "recordFile", name: text(f.data) };
  if (f.type === DataType.CONTROL && f.cmd === 4) {
    const v = f.data[0] ?? 0;
    return { kind: "battery", percent: Math.min(v, 100), charging: v === 110 };
  }
  if (f.type === DataType.CONTROL && f.cmd === 11) return { kind: "version", version: text(f.data) };
  if (f.type === DataType.CONTROL && f.cmd === 13) return { kind: "sn", sn: text(f.data) };
  if (f.type === DataType.BUTTON && f.cmd === 20) return { kind: "deviceState", recording: f.data[0] === 1 };
  if (f.type === DataType.BUTTON && f.cmd === 22) {
    // 錄音時間：2 bytes little-endian（秒）
    return { kind: "recordTime", seconds: (f.data[0] ?? 0) | ((f.data[1] ?? 0) << 8) };
  }
  if (f.type === DataType.BUTTON && [1, 3, 5, 7].includes(f.cmd)) {
    const action = ({ 1: "start", 3: "stop", 5: "pause", 7: "continue" } as const)[f.cmd as 1 | 3 | 5 | 7];
    return { kind: "button", action };
  }
  return { kind: "unknown", type: f.type, cmd: f.cmd, data: f.data };
}

/**
 * 即時音訊是 40 bytes 一包的 Opus（和錄音筆存在 D 槽的檔案同一種格式）。
 * 通知的長度不一定剛好是 40 的倍數，所以先累積，再切成一包一包。
 */
export class OpusPacketAssembler {
  private buf = new Uint8Array(0);
  private readonly packetBytes: number;

  constructor(packetBytes = 40) {
    this.packetBytes = packetBytes;
  }

  push(data: Uint8Array): Uint8Array[] {
    const merged = new Uint8Array(this.buf.length + data.length);
    merged.set(this.buf);
    merged.set(data, this.buf.length);
    const packets: Uint8Array[] = [];
    let off = 0;
    for (; off + this.packetBytes <= merged.length; off += this.packetBytes) {
      packets.push(merged.slice(off, off + this.packetBytes));
    }
    this.buf = merged.slice(off);
    return packets;
  }
}
