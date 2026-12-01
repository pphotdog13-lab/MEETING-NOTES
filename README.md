# 會議紀錄（meeting-notes）

把錄音筆的錄音檔轉成逐字稿，再用 Claude 整理成會議紀錄（摘要、討論重點、決議、待辦事項）。

- **語音轉文字**：Cloudflare Workers AI（記在 Cloudflare 帳號，不需要 OpenAI 帳號）
  - `@cf/openai/whisper-large-v3-turbo`：預設，切成 2 分鐘一段辨識，沒有說話者
  - `@cf/deepgram/nova-3`：標註說話者（測試中）。說話者編號只在同一次請求內一致，所以整場錄音一次送（上限約 95 MB）
- **直接錄音**：瀏覽器麥克風，每 60 秒送一段給 Whisper（邊錄邊出字）；同時用 MediaRecorder 存一份壓縮錄音，給下載與說話者標註用
- **會議紀錄**：預設是免費做法：按「複製給 Claude 整理」，把整理指示和逐字稿貼到 claude.ai（用你的 Claude 訂閱），再把結果貼回來存檔。
  若在 Cloudflare 設定了 `ANTHROPIC_API_KEY`，會多一個「用 API 自動產生」按鈕（`claude-opus-5-5`，按用量付費）。
- **歷史紀錄**：Cloudflare D1（逐字稿、會議紀錄、標題、日期；錄音檔本身不存）
- **部署**：Cloudflare Workers，透過 `@opennextjs/cloudflare`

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
   | `ANTHROPIC_API_KEY` | （選填）Anthropic API key；設了才會出現「用 API 自動產生」，會產生 API 費用 |
   | `APP_PASSCODE` | 網頁通行碼，自己設一組，避免陌生人用掉你的額度 |

3. Workers AI 不用另外設定，`wrangler.jsonc` 裡的 `ai` binding 會自動接上。
4. D1 資料庫也不用手動建：`wrangler.jsonc` 的 `d1_databases` 沒寫 `database_id`，第一次部署時 wrangler 會自動建立名為 `meeting-notes` 的資料庫；資料表由程式第一次使用時自動建立。
   如果部署時出現 D1 相關錯誤，改成在後台 **Storage & Databases → D1** 手動建立 `meeting-notes`，把 Database ID 填進 `wrangler.jsonc` 的 `database_id`。

`wrangler.jsonc` 裡的 `"keep_vars": true` 不要拿掉，否則每次部署都會清掉後台設定的密鑰。

## 本機開發

```bash
npm install
npx wrangler login        # Workers AI 需要登入 Cloudflare
echo 'ANTHROPIC_API_KEY=sk-ant-...' >> .dev.vars
echo 'APP_PASSCODE=test' >> .dev.vars
npm run dev
```

部署前的檢查：`npx opennextjs-cloudflare build`
