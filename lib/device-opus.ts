// 錄音筆（PNote）存的 .opus 檔不是標準 Ogg Opus，而是一串沒有外殼的 Opus 封包：
// 每個封包固定 40 bytes（code 3 + CBR padding），16 kHz 單聲道，每包 20 ms。
// 一般播放器讀不了。這裡負責辨認格式、切出封包；解碼交給 opus-decoder（WebAssembly）。

export const DEVICE_PACKET_BYTES = 40;
const OGG_MAGIC = [0x4f, 0x67, 0x67, 0x53]; // "OggS"：標準 Ogg 檔不是錄音筆格式

/** 判斷是不是錄音筆的裸 Opus 封包檔。 */
export function isDeviceRawOpus(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length % DEVICE_PACKET_BYTES !== 0) return false;
  if (OGG_MAGIC.every((b, i) => bytes[i] === b)) return false;
  // 抽查前幾包：每包都要是 code 3（TOC 低兩位 = 3）、只含 1 個 frame，且 padding 長度合理。
  const checks = Math.min(20, bytes.length / DEVICE_PACKET_BYTES);
  for (let i = 0; i < checks; i++) {
    const p = bytes.subarray(i * DEVICE_PACKET_BYTES, (i + 1) * DEVICE_PACKET_BYTES);
    if ((p[0] & 0x03) !== 3) return false;
    if ((p[1] & 0x3f) !== 1) return false;
  }
  return true;
}

/** 把裸封包切成一個個 40-byte 的 Opus 封包。 */
export function splitDevicePackets(bytes: Uint8Array): Uint8Array[] {
  const packets: Uint8Array[] = [];
  for (let off = 0; off + DEVICE_PACKET_BYTES <= bytes.length; off += DEVICE_PACKET_BYTES) {
    packets.push(bytes.subarray(off, off + DEVICE_PACKET_BYTES));
  }
  return packets;
}

/** 由 Opus TOC 算出一個封包的取樣數（以 48 kHz 計，Ogg granule 用）。 */
export function opusPacketSamples48k(packet: Uint8Array): number {
  const toc = packet[0];
  const config = toc >> 3;
  let frameSamples: number;
  if (config < 12) {
    frameSamples = [480, 960, 1920, 2880][config & 3]; // SILK: 10/20/40/60 ms
  } else if (config < 16) {
    frameSamples = (config & 1) === 0 ? 480 : 960; // Hybrid: 10/20 ms
  } else {
    frameSamples = [120, 240, 480, 960][config & 3]; // CELT: 2.5/5/10/20 ms
  }
  const code = toc & 3;
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 0x3f : 2;
  return frameSamples * frames;
}

/** 封包總長度（秒）。 */
export function packetsDurationSeconds(packets: Uint8Array[]): number {
  let samples = 0;
  for (const p of packets) samples += opusPacketSamples48k(p);
  return samples / 48000;
}
