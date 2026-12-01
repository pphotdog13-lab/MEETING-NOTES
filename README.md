# 會議紀錄（meeting-notes）

把錄音筆的錄音檔轉成逐字稿，再用 Claude 整理成會議紀錄（摘要、討論重點、決議、待辦事項）。

- **語音轉文字**：Cloudflare Workers AI（記在 Cloudflare 帳號，不需要 OpenAI 帳號）
  - `@cf/openai/whisper-large-v3-turbo`：預設，切成 2 分鐘一段辨識，沒有說話者
  - `@cf/deepgram/nova-3`：標註說話者（測試中）。說話者編號只在同一次請求內一致，所以整場錄音一次送（上限約 95 MB）
- **直接錄音**：瀏覽器麥克風，每 60 秒送一段給 Whisper（邊錄邊出字）；同時用 MediaRecorder 存一份壓縮錄音，給下載與說話者標註用
- **會議紀錄、翻譯**：只用 Claude 訂閱、不用 Anthropic API。按「複製給 Claude 整理」或「複製給 Claude 翻譯」，把指示和內容貼到 claude.ai，再把結果貼回來存檔。
  翻譯支援 English／繁體中文／한국어／日本語，可以翻逐字稿或會議紀錄；結果存在 D1 的 `outputs` 表，與會議一起顯示、搜尋、刪除。
- **歷史紀錄**：Cloudflare D1（逐字稿、會議紀錄、標題、日期；錄音檔本身不存）
- **部署**：Cloudflare Workers，透過 `@opennextjs/cloudflare`

## homeserver 自動處理（Claude 訂閱）

家裡 homeserver 上的 [claude-proxy](https://github.com/pphotdog13-lab/claude-proxy) 會定時來領工作，用 Claude 訂閱（Agent SDK + OAuth，不用 API key）
產生會議紀錄或翻譯，交回後網頁自動顯示。指示和內容與「複製給 Claude」的是同一份。

- `GET /api/jobs/pending`：領工作（`Authorization: Bearer $JOB_RUNNER_SECRET`）
- `POST /api/jobs/{id}/result`：交回 `{ output }`，或 `{ error, retry }`（`retry: true` 代表訂閱額度用完，工作延後放回佇列）
- 領走 20 分鐘沒交回會自動放回佇列；排隊超過一天放棄
- homeserver 每次領工作會更新心跳（最多每分鐘寫一次），網頁據此顯示是否在線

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
4. D1 資料庫也不用手動建：`wrangler.jsonc` 的 `d1_databases` 沒寫 `database_id`，第一次部署時 wrangler 會自動建立名為 `meeting-notes` 的資料庫；資料表由程式第一次使用時自動建立。
   如果部署時出現 D1 相關錯誤，改成在後台 **Storage & Databases → D1** 手動建立 `meeting-notes`，把 Database ID 填進 `wrangler.jsonc` 的 `database_id`。

`wrangler.jsonc` 裡的 `"keep_vars": true` 不要拿掉，否則每次部署都會清掉後台設定的密鑰。

## 本機開發

```bash
npm install
npx wrangler login        # Workers AI 需要登入 Cloudflare
echo 'APP_PASSCODE=test' >> .dev.vars
npm run dev
```

部署前的檢查：`npx opennextjs-cloudflare build`
