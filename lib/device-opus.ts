// 錄音筆（PNote）存的 .opus 檔不是標準 Ogg Opus，而是一串沒有外殼的 Opus 封包：
// 每個封包固定 40 bytes（code 3 + CBR padding），16 kHz 單聲道，每包 20 ms。
// 一般播放器讀不了。這裡負責辨認格式、切出封包；解碼交給 opus-decoder（WebAssembly）。
// 需要整檔送去辨識（說話者標註）時，再把封包包成標準 Ogg Opus（RFC 7845）。

export const DEVICE_PACKET_BYTES = 40;
const OGG_MAGIC = [0x4f, 0x67, 0x67, 0x53]; // "OggS"：標準 Ogg 檔不是錄音筆格式

/**
 * 判斷是不是錄音筆的裸 Opus 封包檔。
 * 錄音筆的封包有兩種寫法，都要接受：
 * - code 3 + padding（資料不滿 40 bytes 時，後面補 0），例如開頭 0x4B 0x41
 * - code 0（資料剛好填滿 40 bytes，整包就是一個 frame），例如開頭 0x48
 * 共同點是每包的編碼設定（TOC 前 5 bits 與單／雙聲道）都一樣。
 */
export function isDeviceRawOpus(bytes: Uint8Array): boolean {
  if (bytes.length === 0 || bytes.length % DEVICE_PACKET_BYTES !== 0) return false;
  if (OGG_MAGIC.every((b, i) => bytes[i] === b)) return false;
  const total = bytes.length / DEVICE_PACKET_BYTES;
  const checks = Math.min(200, total);
  const config = bytes[0] & 0xfc; // TOC 去掉最後 2 bits（frame 數的寫法）
  for (let i = 0; i < checks; i++) {
    const p = bytes.subarray(i * DEVICE_PACKET_BYTES, (i + 1) * DEVICE_PACKET_BYTES);
    if ((p[0] & 0xfc) !== config) return false;
    const code = p[0] & 0x03;
    if (code === 3 && (p[1] & 0x3f) !== 1) return false;
    if (code === 1 || code === 2) return false;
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

// ---- Ogg 容器（整檔送去說話者標註用） ----

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

function oggCrc(data: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < data.length; i++) {
    crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ data[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

const SERIAL = 0x504e4f54; // "PNOT"

function oggPage(
  packets: Uint8Array[],
  granule: bigint,
  sequence: number,
  flags: number,
): Uint8Array {
  const lacing: number[] = [];
  for (const p of packets) {
    let n = p.length;
    while (n >= 255) {
      lacing.push(255);
      n -= 255;
    }
    lacing.push(n);
  }
  if (lacing.length > 255) throw new Error("too many segments for one Ogg page");
  const bodyLen = packets.reduce((s, p) => s + p.length, 0);
  const page = new Uint8Array(27 + lacing.length + bodyLen);
  const view = new DataView(page.buffer);
  page.set(OGG_MAGIC, 0);
  page[4] = 0; // version
  page[5] = flags;
  view.setBigUint64(6, granule, true);
  view.setUint32(14, SERIAL, true);
  view.setUint32(18, sequence, true);
  view.setUint32(22, 0, true); // CRC 先填 0
  page[26] = lacing.length;
  page.set(lacing, 27);
  let off = 27 + lacing.length;
  for (const p of packets) {
    page.set(p, off);
    off += p.length;
  }
  view.setUint32(22, oggCrc(page), true);
  return page;
}

function opusHead(inputSampleRate: number): Uint8Array {
  const head = new Uint8Array(19);
  const view = new DataView(head.buffer);
  head.set(new TextEncoder().encode("OpusHead"), 0);
  head[8] = 1; // version
  head[9] = 1; // channels
  view.setUint16(10, 312, true); // pre-skip
  view.setUint32(12, inputSampleRate, true);
  view.setInt16(16, 0, true); // output gain
  head[18] = 0; // channel mapping family
  return head;
}

function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode("meeting-notes");
  const tags = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(tags.buffer);
  tags.set(new TextEncoder().encode("OpusTags"), 0);
  view.setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true); // 0 個 comment
  return tags;
}

/** 把 Opus 封包包成一個完整的 Ogg Opus 檔。 */
export function packetsToOggOpus(packets: Uint8Array[], inputSampleRate = 16000): Uint8Array {
  const pages: Uint8Array[] = [];
  let seq = 0;
  pages.push(oggPage([opusHead(inputSampleRate)], BigInt(0), seq++, 0x02)); // BOS
  pages.push(oggPage([opusTags()], BigInt(0), seq++, 0x00));

  const PACKETS_PER_PAGE = 50; // 每頁約 1 秒
  let granule = BigInt(0);
  for (let i = 0; i < packets.length; i += PACKETS_PER_PAGE) {
    const group = packets.slice(i, i + PACKETS_PER_PAGE);
    for (const p of group) granule += BigInt(opusPacketSamples48k(p));
    const isLast = i + PACKETS_PER_PAGE >= packets.length;
    pages.push(oggPage(group, granule, seq++, isLast ? 0x04 : 0x00)); // EOS
  }

  const total = pages.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of pages) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
