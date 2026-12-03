# homeserver：本機語音辨識（Whisper）

網頁「辨識方式」選 **🏠 homeserver 本機** 時，錄音檔會交給這台機器用 [faster-whisper](https://github.com/SYSTRAN/faster-whisper) 辨識：
不花 Workers AI 額度、錄音不經過其他雲端語音服務（網站辨識完就刪掉暫存的音檔）。
有勾「轉完逐字稿後自動執行」的話，辨識完會接著自動做校正錯字、會議紀錄、翻譯、心智圖（交給 claude-proxy）。

和 claude-proxy 分開跑：claude-proxy 不會領語音辨識的工作，這個 worker 也只領語音辨識。

## 安裝（Ubuntu / Debian）

```bash
sudo apt install -y python3-venv
mkdir -p ~/meeting-whisper && cd ~/meeting-whisper
python3 -m venv .venv
.venv/bin/pip install faster-whisper opencc-python-reimplemented
curl -fsSLo whisper_worker.py https://raw.githubusercontent.com/pphotdog13-lab/MEETING-NOTES/claude/blissful-bell-vnmsza/homeserver/whisper_worker.py
```

（repo 是私人的話 curl 會失敗；改成從 GitHub 網頁下載 `homeserver/whisper_worker.py` 放到 `~/meeting-whisper/`。）

建立 `~/meeting-whisper/.env`（兩個值和 claude-proxy 的 `MEETING_NOTES_BASE`、`MEETING_NOTES_SECRET` 一樣）：

```
MEETING_NOTES_BASE=https://你的網站網址
MEETING_NOTES_SECRET=跟網站 JOB_RUNNER_SECRET 同一串
WHISPER_MODEL=large-v3-turbo
```

```bash
chmod 600 ~/meeting-whisper/.env
```

先手動試一次（第一次會下載模型，約 1.6 GB）：

```bash
cd ~/meeting-whisper && set -a && . ./.env && set +a && .venv/bin/python whisper_worker.py
```

看到「開始：…」後，到網頁選「🏠 homeserver 本機」上傳一個短的錄音檔，這裡會印出「領到工作」「完成」。Ctrl+C 停掉，再設成開機自動跑：

```bash
sed "s/YOUR_USER/$USER/g" meeting-whisper.service | sudo tee /etc/systemd/system/meeting-whisper.service
sudo systemctl daemon-reload && sudo systemctl enable --now meeting-whisper
journalctl -u meeting-whisper -f
```

（`meeting-whisper.service` 在這個 repo 的 `homeserver/` 資料夾，先下載到 `~/meeting-whisper/`。）

## 速度與模型

| `WHISPER_MODEL` | 準確度 | CPU 上大約速度（8 核心） |
|---|---|---|
| `large-v3-turbo`（預設） | 最好 | 1 小時錄音約 15～30 分鐘 |
| `medium` | 好 | 比 turbo 稍慢或差不多 |
| `small` | 普通 | 約快 3 倍 |

速度只是估計，實際看機器；worker 的紀錄會印出每個檔案花了幾分鐘。有 NVIDIA 顯卡可以設 `WHISPER_DEVICE=cuda`、`WHISPER_COMPUTE_TYPE=float16`。

其他設定：`WHISPER_THREADS`（CPU 執行緒，0 = 自動）、`WHISPER_BEAM_SIZE`（預設 5，調小會快一點）、`POLL_SECONDS`（預設 15）。

## 運作方式

1. 網頁把錄音檔切成 1 MB 上傳到網站（D1 暫存；錄音筆的原始 Opus 會先包成 Ogg）
2. worker `GET /api/jobs/pending?worker=whisper` 領工作 → `GET /api/jobs/{id}/audio?part=N` 下載
3. 辨識中每 20 秒 `POST /api/jobs/{id}/progress`（網頁顯示百分比；也讓網站知道還在跑）
4. `POST /api/jobs/{id}/result` 交回每段的時間與文字 → 網站排成逐字稿、刪掉音檔
5. 網頁上取消或刪掉這筆紀錄時，worker 下次回報進度會收到 409，自動停下來
