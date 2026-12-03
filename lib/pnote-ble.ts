// 用瀏覽器的 Web Bluetooth 直接連錄音筆（PNote）。
// 支援：電腦與 Android 上的 Chrome / Edge。iPhone / iPad 的瀏覽器沒有 Web Bluetooth。
//
// 流程（對照官方 SDK）：
//   選擇裝置 → 連 GATT → 服務 AE20 → 寫入特性 AE21、通知特性 AE22（回應）、AE23（錄音資料）
//   → 同步時間 → 告訴錄音筆 App 在前景 → 查電量、狀態
//   開始錄音（01 00）後，錄音筆會一直送「類別 1 指令 1」的封包，裡面是 40 bytes 一包的 Opus。

import {
  buildFrame,
  Commands,
  interpretFrame,
  parseFrame,
  PNOTE_NOTIFY,
  PNOTE_NOTIFY_RECORD,
  PNOTE_SERVICE,
  PNOTE_WRITE,
  type DeviceEvent,
} from "./pnote-protocol";

export function isWebBluetoothAvailable(): boolean {
  return typeof navigator !== "undefined" && "bluetooth" in navigator && !!navigator.bluetooth;
}

export interface PNoteCallbacks {
  onEvent: (e: DeviceEvent) => void;
  onDisconnect: () => void;
  /** 除錯用：每一筆收到／送出的原始資料。 */
  onLog?: (direction: "in" | "out", bytes: Uint8Array) => void;
}

export class PNoteDevice {
  private device: BluetoothDevice | null = null;
  private writeChar: BluetoothRemoteGATTCharacteristic | null = null;
  private notifyChars: BluetoothRemoteGATTCharacteristic[] = [];
  private seq = 0;
  private writeQueue: Promise<void> = Promise.resolve();
  private readonly cb: PNoteCallbacks;

  constructor(cb: PNoteCallbacks) {
    this.cb = cb;
  }

  get name(): string {
    return this.device?.name ?? "錄音筆";
  }

  get connected(): boolean {
    return !!this.device?.gatt?.connected;
  }

  /**
   * 跳出瀏覽器的裝置選擇視窗（一定要在點擊事件裡呼叫）。
   * showAll：找不到時改列出附近所有藍牙裝置（有些錄音筆的廣播裡沒有服務 UUID）。
   */
  async connect(showAll = false): Promise<void> {
    const bt = navigator.bluetooth;
    this.device = await bt.requestDevice(
      showAll
        ? { acceptAllDevices: true, optionalServices: [PNOTE_SERVICE] }
        : { filters: [{ services: [PNOTE_SERVICE] }], optionalServices: [PNOTE_SERVICE] },
    );
    this.device.addEventListener("gattserverdisconnected", this.onDisconnected);
    const server = await this.device.gatt!.connect();
    const service = await server.getPrimaryService(PNOTE_SERVICE);
    this.writeChar = await service.getCharacteristic(PNOTE_WRITE);
    this.notifyChars = [];
    for (const uuid of [PNOTE_NOTIFY, PNOTE_NOTIFY_RECORD]) {
      try {
        const c = await service.getCharacteristic(uuid);
        c.addEventListener("characteristicvaluechanged", this.onNotify);
        await c.startNotifications();
        this.notifyChars.push(c);
      } catch {
        // 有些型號可能沒有 AE23；音訊也會從 AE22 送來，少一個不影響。
      }
    }
    if (this.notifyChars.length === 0) throw new Error("錄音筆沒有提供通知特性（AE22／AE23）");

    // 對照官方 SDK：連線後同步時間（序號歸零）、告訴錄音筆 App 在前景，再查電量與狀態。
    this.seq = 0;
    await this.send(Commands.syncTime(new Date()));
    await this.send(Commands.appShowState(1));
    await this.send(Commands.getBattery());
    await this.send(Commands.getDeviceState());
    await this.send(Commands.getLowPowerMode()).catch(() => {});
  }

  async disconnect(): Promise<void> {
    for (const c of this.notifyChars) {
      c.removeEventListener("characteristicvaluechanged", this.onNotify);
      await c.stopNotifications().catch(() => {});
    }
    this.notifyChars = [];
    this.device?.gatt?.disconnect();
  }

  /** 送一個指令（依序送出，不會同時寫入）。 */
  send(payload: number[]): Promise<void> {
    const frame = buildFrame(payload, this.seq++);
    const run = async () => {
      const c = this.writeChar;
      if (!c) throw new Error("錄音筆還沒連線");
      this.cb.onLog?.("out", frame);
      const buf = frame.buffer as ArrayBuffer;
      if (c.properties.write) await c.writeValueWithResponse(buf);
      else await c.writeValueWithoutResponse(buf);
    };
    const p = this.writeQueue.then(run, run);
    this.writeQueue = p.catch(() => {});
    return p;
  }

  startRecord = () => this.send(Commands.startRecord());
  stopRecord = () => this.send(Commands.stopRecord());
  pauseRecord = () => this.send(Commands.pauseRecord());
  continueRecord = () => this.send(Commands.continueRecord());
  getBattery = () => this.send(Commands.getBattery());
  listFiles = () => this.send(Commands.getAudioList());
  downloadFile = (name: string, offset = 0) => this.send(Commands.getFileData(name, offset));
  stopDownload = () => this.send(Commands.stopFileInput());

  private onNotify = (e: Event) => {
    const value = (e.target as BluetoothRemoteGATTCharacteristic).value;
    if (!value) return;
    const bytes = new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    this.cb.onLog?.("in", bytes);
    const frame = parseFrame(bytes);
    if (!frame) return;
    this.cb.onEvent(interpretFrame(frame));
  };

  private onDisconnected = () => {
    this.writeChar = null;
    this.notifyChars = [];
    this.cb.onDisconnect();
  };
}
