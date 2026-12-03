# 會議紀錄（meeting-notes）

把錄音筆的錄音檔轉成逐字稿，再用 Claude 整理成會議紀錄（摘要、討論重點、決議、待辦事項）。

- **語音轉文字**：Cloudflare Workers AI（記在 Cloudflare 帳號，不需要 OpenAI 帳號）
  - `@cf/openai/whisper-large-v3-turbo`：預設，切成 2 分鐘一段辨識，沒有說話者
  - `@cf/deepgram/nova-3`：標註說話者（測試中）。說話者編號只在同一次請求內一致，所以整場錄音一次送（上限約 95 MB）
  - 🏠 homeserver 本機 Whisper：不花 Workers AI 額度，安裝見 [homeserver/README.md](homeserver/README.md)
- **直接錄音**：瀏覽器麥克風，每 15～60 秒（可選，預設 20 秒，在安靜處切開）送一段給 Whisper（邊錄邊出字）；同時用 MediaRecorder 存一份壓縮錄音，給下載與說話者標註用
- **會議紀錄、翻譯**：只用 Claude 訂閱、不用 Anthropic API。按「複製給 Claude 整理」或「複製給 Claude 翻譯」，把指示和內容貼到 claude.ai，再把結果貼回來存檔。
  翻譯支援 English／繁體中文／한국어／日本語，可以翻逐字稿或會議紀錄；結果存在 D1 的 `outputs` 表，與會議一起顯示、搜尋、刪除。
- **歷史紀錄**：Cloudflare D1（逐字稿、會議紀錄、標題、日期；錄音檔本身不存）
- **部署**：Cloudflare Workers，透過 `@opennextjs/cloudflare`

## 功能一覽

- 上傳錄音檔（錄音筆 .opus、mp3、m4a…）或直接用麥克風錄音（每 15～60 秒邊錄邊轉）
- 說話者標註（Nova-3）與改名、⭐ 重點標記（含錄音中「標記這一刻」）
- 會議紀錄模板：一般會議／業務拜訪／Seminar；翻譯（English／繁中／한국어／日本語）；心智圖
- 會議紀錄下方「加到 Google 日曆」：會議、下次會議、每項待辦（或下載 .ics）
- 匯出：.md、Word（.docx）、列印／PDF；心智圖可下載 SVG
- 唯讀分享連結 `/share/{token}`：不用通行碼即可檢視，可選是否含逐字稿，隨時停止分享
- 歷史紀錄：自動存檔、搜尋（含翻譯內容）、重新開啟
- 📚 常用詞庫：一次設定、所有會議適用。一般詞給 Whisper 當提示、給 Claude 校正當正確寫法；「錯 → 對」辨識完直接自動更正
- ⚡ 一鍵全自動：校正錯字 → 會議紀錄 → 翻譯 → 心智圖（homeserver 依序處理，可設成轉完逐字稿後自動開始）
- 🔵 錄音筆藍牙：即時錄音邊錄邊轉；讀取錄音筆裡的檔案清單、下載後直接轉逐字稿
- 💬 問會議問題：問「所有會議」或「這場會議」，由 homeserver 用 Claude 訂閱回答，問答紀錄會保留
- ✉️ 寄給與會者：開 Gmail／郵件 App，主旨、內文（純文字）、收件人與線上版本連結都填好

## homeserver 自動處理（Claude 訂閱）

家裡 homeserver 上的 [claude-proxy](https://github.com/pphotdog13-lab/claude-proxy) 會定時來領工作，用 Claude 訂閱（Agent SDK + OAuth，不用 API key）
產生會議紀錄或翻譯，交回後網頁自動顯示。指示和內容與「複製給 Claude」的是同一份。

- `GET /api/jobs/pending`：領工作（`Authorization: Bearer $JOB_RUNNER_SECRET`）
- `POST /api/jobs/{id}/result`：交回 `{ output }`，或 `{ error, retry }`（`retry: true` 代表訂閱額度用完，工作延後放回佇列）
- 領走 20 分鐘沒交回會自動放回佇列；排隊超過一天放棄
- homeserver 每次領工作會更新心跳（最多每分鐘寫一次），網頁據此顯示是否在線
- 一鍵全自動：工作帶著後續步驟（`jobs.chain`），完成時伺服器用最新內容組下一步、自動排入
- 語音辨識工作（`transcribe`）只給 `?worker=whisper` 的本機 Whisper worker 領，claude-proxy 不會拿到；見 [homeserver/README.md](homeserver/README.md)

## 錄音筆檔案格式

錄音筆（PNote）D 槽裡的 `.opus` 不是標準 Ogg Opus，而是一串裸的 Opus 封包：
每包固定 40 bytes（code 3 + padding）、16 kHz 單聲道、每包 20 ms。
`lib/device-opus.ts` 會把它包成標準 Ogg Opus，瀏覽器再解碼、切成 2 分鐘一段的 16 kHz WAV，逐段送去辨識。
mp3 / m4a / wav 等一般音檔也可以直接上傳。

## 部署到 Cloudflare

1. Cloudflare 後台 → **Workers & Pages → Create → Import a repository**，選這個 repo。
   - Build command：`npx opennextjs-cloudflare build`
   - Deploy command：`npx wrangler deploy`
2. 部署完成後，到 **Settings → Variables and Secrets** 加上（選 Secret）：

   | 名稱 | 用途 |
   |---|---|
   | `APP_PASSCODE` | 網頁通行碼，自己設一組，避免陌生人用掉你的額度 |
   | `JOB_RUNNER_SECRET` | （選填）homeserver 自動處理用的密鑰，隨機產生一長串；homeserver 的 `MEETING_NOTES_SECRET` 填同一串。設了才會出現「🏠 自動整理／自動翻譯」 |

3. Workers AI 不用另外設定，`wrangler.jsonc` 裡的 `ai` binding 會自動接上。
4. D1 資料庫 `meeting-notes` 已在後台建立，ID 寫在 `wrangler.jsonc`；資料表由程式第一次使用時自動建立，不用跑 migration。

`wrangler.jsonc` 裡的 `"keep_vars": true` 不要拿掉，否則每次部署都會清掉後台設定的密鑰。

## 本機開發

```bash
npm install
npx wrangler login        # Workers AI 需要登入 Cloudflare
echo 'APP_PASSCODE=test' >> .dev.vars
npm run dev
```

部署前的檢查：`npx opennextjs-cloudflare build`
