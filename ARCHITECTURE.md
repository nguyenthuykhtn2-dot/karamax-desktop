# Karamax — Tài Liệu Kiến Trúc Hệ Thống (`ARCHITECTURE.md`)

> Tên sản phẩm chính thức: **Karamax** *(thư mục dữ liệu nội bộ `%APPDATA%\KaraStudioAI_Data` và tiền tố biến môi trường `KARASTUDIO_*` được giữ nguyên để tương thích ngược 100% với dự án & bộ học sẵn có)*
> Phiên bản tài liệu: `1.5` (2026-12-07 — Desktop `v1.5.0` · CloudServer `v1.4.0`)
> Thư mục gốc ứng dụng: `J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app`
> Dữ liệu người dùng bền vững: `%APPDATA%\KaraStudioAI_Data`

---

## 1. Tổng Quan Kiến Trúc 2 Tầng (`Client Local` vs `Cloud Server`)

**Karamax** được thiết kế theo mô hình **Hybrid Commercial Architecture** nhằm:
- Bảo vệ tuyệt đối tài sản trí tuệ lõi: bộ model tự huấn luyện **`[NT 30K]`** (`#5`) và toàn bộ bộ não căn chữ/hậu xử lý (`#3`) trên cụm VPS CPU riêng (**0đ GPU biến đổi**).
- Đẩy toàn bộ tác vụ nặng có mã nguồn mở công khai (tách nhạc UVR/RoFormer `#6`, mô hình đa ngữ 99 ngôn ngữ `faster-whisper-large-v3-turbo` MIT, preview 60fps & render 1080p/4K `#7–#10`) về chạy trực tiếp trên GPU/CPU máy khách (`0%` tải VPS).

### Phân định ranh giới thành phần

| Mã | Thành phần | Vị trí chạy | Ghi chú triển khai |
|---|---|---|---|
| **#1** | Tài khoản, Bản quyền (`Ed25519`, offline 7 ngày, `PRO_MAX_DEVICES=1`), Khiên chống spam 4 lớp, Gói Pro `99k/tháng` Không giới hạn, Webhook VietQR | **Cloud Server** (`control_api`) | Xác thực chữ ký Public Key ghim cứng trong V8 bytecode `licenseGuard.jsc` + thu hồi thiết bị tức thì qua `X-Karamax-Device` |
| **#2** | Gemini / ElevenLabs ASR (**BYOK**) + Tự kiểm định lỗ hổng âm thanh (tối đa 2 lượt re-listen + `dynaudnorm` + cứu vocal wet) | **Client Local** (`server/local/`) | Khách tự nhập key (DPAPI + AES-256-GCM); chỉ gửi JSON text (~20 KB) lên `/v1/align/postprocess` |
| **#3** | Bộ não căn chữ & hậu xử lý (`joint_scorer.py`, `joint_weights.json`, `mashupAligner`, `lyricsAligner`, `sectionMapParser`, `aiSelfLearning` / `teacher_priors`, `acoustic_onsets.py`, `acoustic_repeat_match.py`, `beat_grid.py`) | **Cloud Server** (`control_api` in-process + VPS CPU Worker) | Nhánh `#3 postprocess` chạy trực tiếp in-process trong `control_api` (`0ms` HTTP nội bộ); bản thương mại gửi khách bị **loại bỏ 100%** (`brain=0`) |
| **#4** | Kho Template Karaoke VIP & Intro Presets | **Cloud Server** (Cloudflare R2) | Cấp Signed URL thời hạn 5 phút |
| **#5** | Bộ model AI độc quyền **`[NT 30K]`**: `NT_whisper_singing_30k_ct2` (`CTranslate2 INT8`) + `NT_wav2vec2_vn_30k_ctc` (`ONNX Selective INT8` `340.5 MB`, sai lệch `0.45ms` so với FP32) | **Cloud Server** (Cụm **Multi-VPS CPU** 4–8 Core / 8 GB RAM, ~1.2 GB RAM) | Điều phối `WORKER_URLS` Least-Busy + Failover 0-downtime + 2 làn hàng đợi (`regionQueue` ~0.5–1s & `gpuQueue` `Pro > Free`) |
| **#6** | Tách nhạc Local (`separate.py`, `mel_band_roformer.py`) + **Gói Đa Ngữ Công Khai Tùy Chọn** (`local_multilingual.py` — MIT `faster-whisper-large-v3-turbo`, 99 ngôn ngữ) | **Client Local** (`python_worker/`) | Tải theo nhu cầu qua Setup Wizard (`default_cpu`, `rtx_roformer`, `multilingual_turbo`); chỉ gửi ~20 KB JSON lên `#3` |
| **#7–#10** | Xuất phụ đề (`.ASS`/`.KMX`/`.LRC`/`.SRT`), Render 1080p/4K (Skia/NVENC/FFmpeg/WebCodecs), UI đóng băng (`out/renderer/assets/index-BMfrwukX.js`), Plugin Adobe Premiere (`.prm` + Frame Server) | **Client Local** | Khóa xuất sạch 4K & Batch Auto-Pilot bằng License Ed25519 tại 5 cửa xuất |

---

## 2. Cấu Trúc Thư Mục Nguồn & Đầu Ra Build

```text
resources/app/
├── ARCHITECTURE.md               # Tài liệu này (bản đồ hệ thống)
├── AI_EDITING_RULES.md           # Luật cứng cho mọi phiên sửa code về sau
├── CHANGELOG.md                  # Nhật ký phát hành theo SemVer
├── THIRD_PARTY_LICENSES.txt      # Tổng hợp giấy phép mã nguồn mở
├── package.json                  # Scripts build & dependencies
│
├── electron/                     # [SOURCE] Vỏ desktop Electron (KHÔNG sửa trực tiếp out/main/)
│   ├── main.js                   # Main process: X-App-Token webRequest, port fallback, log xoay vòng, DPAPI key, cleanQuit
│   └── preload.cjs               # ContextBridge IPC an toàn
│
├── shared/                       # [SOURCE] Thuật toán dùng chung (không phụ thuộc Node I/O)
│   ├── chordCleaner.mjs
│   ├── entitlementPolicy.mjs     # Chính sách Freemium & 5 cổng xuất Pro (đồng bộ 1:1 với CloudServer + Addon UI)
│   ├── vietnameseLyricSplitter.mjs
│   ├── vniEncoder.mjs
│   ├── actorTagIcons.mjs
│   ├── beatSignalRules.mjs
│   ├── karaokeSlotScheduler.mjs
│   ├── karamaxSignals.mjs
│   └── karamaxStyleResolver.mjs
│
├── server/                       # [SOURCE] Backend Express chia 2 nhánh sạch
│   ├── index.mjs                 # Điểm vào Express: auth X-App-Token, CORS khóa nội bộ, mount routers
│   ├── local/                    # [GIỮ TRÊN CLIENT] Media, Render, Export, Projects, BYOK #2
│   │   ├── subtitles.mjs
│   │   ├── geminiAudioAligner.mjs
│   │   ├── hardware.mjs
│   │   ├── loiNhacSong.mjs
│   │   ├── lyricsCache.mjs
│   │   ├── media.mjs
│   │   ├── pythonDaemon.mjs
│   │   ├── fonts.mjs
│   │   ├── projects.mjs
│   │   ├── semaphore.mjs
│   │   ├── tempGc.mjs
│   │   ├── templates.mjs
│   │   ├── assGenerator.mjs
│   │   ├── audioExporter.mjs
│   │   ├── renderer.mjs
│   │   ├── karamaxKax.mjs
│   │   ├── secretStore.mjs       # AES-256-GCM mã hóa BYOK API key & token qua master key DPAPI từ Electron Main
│   │   ├── accountStore.mjs      # Lưu phiên đăng nhập mã hóa, deviceHash, chống chỉnh lùi giờ & aiReceipt
│   │   ├── licenseGuard.mjs      # Xác thực chữ ký Ed25519 (offline 7 ngày) & khóa HTTP 402 trên 5 cổng xuất
│   │   ├── bytecodeLoader.mjs    # Nạp mã byte V8 licenseGuard.jsc trên bản phát hành thương mại
│   │   ├── runtimeProbe.mjs      # Dò FFmpeg/Python/UVR/RTX/VC++, SHA-256 & giải nén ZIP an toàn
│   │   ├── runtimeBootstrap.mjs  # Trình tải gói runtime hỗ trợ HTTP Range Pause/Resume + làm mới phần cứng nóng
│   │   ├── updateManifest.mjs    # SemVer, xác thực chữ ký Ed25519 release_manifest & tải HTTP Range
│   │   ├── autoUpdater.mjs       # Cập nhật tự động 3 tầng (Ed25519 + SHA-256 kép chống TOCTOU + giữ nguyên dữ liệu)
│   │   ├── cloudAlignClient.mjs  # Nén vocal 16kHz MP3 -> gọi CloudServer (#3 + #5) & BYOK #2 -> #3 postprocess
│   │   └── routes/
│   │       ├── context.mjs       # Config whitelist + atomic write + jobProgressMap cap
│   │       ├── system.mjs
│   │       ├── accountRoutes.mjs # Đăng nhập Web/Google 1 chạm, Email, License refresh, gỡ thiết bị, Mẫu VIP
│   │       ├── runtimeRoutes.mjs # API /api/runtime/* cho First-Run Setup Wizard
│   │       ├── updateRoutes.mjs  # API /api/updates/* cho Auto-Updater 3 tầng & nâng cấp bắt buộc
│   │       ├── projects.mjs      # Cổng #2 khóa lưu .ksproj chứa tính năng Pro
│   │       ├── media.mjs
│   │       ├── export.mjs        # Cổng #1/#3/#4/#5 khóa Export Video, Adobe, CapCut, Batch (HTTP 402)
│   │       └── aiLocal.mjs       # Tách nhạc Local #6, prefetch, verify BYOK keys, trạng thái AI
│   └── brain/                    # [NHẤC LÊN CLOUD SERVER #3 — BỊ GỠ Ở BẢN CLIENT THƯƠNG MẠI]
│       ├── alignerCommon.mjs
│       ├── lyricsAligner.mjs
│       ├── mashupAligner.mjs     # Re-export sạch từ mashup/*
│       ├── mashup/
│       │   ├── textNorm.mjs
│       │   ├── segmentMatcher.mjs
│       │   └── timelineMerger.mjs
│       ├── sectionMapParser.mjs
│       ├── aiSelfLearning.mjs    # Barrel xuất ra out/server/aiSelfLearning.mjs ở bản dev
│       ├── learning/
│       │   ├── store.mjs
│       │   ├── calibrator.mjs
│       │   └── priorsExporter.mjs
│       └── routes/
│           └── aiAlign.mjs       # Toàn bộ endpoint canh lời, realign-region, forced-align, section-map, learning
│
├── installer/
│   ├── karamax.nsi               # Kịch bản bộ cài đặt Windows NSIS Modern UI 2 (LZMA Solid, per-user, giữ dữ liệu khi gỡ)
│   └── karamax.ico               # Biểu tượng 4 độ phân giải trích xuất từ Karamax.exe
│
├── docs/
│   ├── BETA_TESTING_GUIDE.md     # Hướng dẫn 1 trang cho Beta Tester (cấu hình, SHA-256, SmartScreen, Sandbox)
│   └── RELEASE_AND_DEPLOY_RUNBOOK.md # Sổ tay phát hành 3 tầng, Certum EV signing, R2 & RunPod deploy
│
├── scripts/
│   ├── build-server.mjs          # Build Electron + Express (--target=dev | --target=client-commercial)
│   ├── build_release.mjs         # Đóng gói bản thương mại sạch + app.asar + V8 bytecode + Electron Fuses
│   ├── verify_release.mjs        # Kiểm thử bảo mật & chống sửa 1 byte app.asar (7/7)
│   ├── build_installer.mjs       # Biên dịch Karamax_Setup_<ver>.exe + installer_manifest.json (SHA-256)
│   ├── release_pipeline.mjs      # Phát hành 1 chạm (npm run release): build + verify + NSIS + EV sign + Ed25519 manifest
│   ├── pack_runtime_zips.mjs     # Đóng gói FFmpeg & Python CPU rút gọn sẵn sàng đẩy Cloudflare R2
│   ├── test_phase6_installer_and_bootstrap.mjs # Kiểm thử GĐ 6 (HTTP 206 Pause/Resume, SHA-256, NSIS silent install/uninstall)
│   └── test_phase7_autoupdate_and_release.mjs  # Kiểm thử GĐ 7 (Ed25519 manifest, HTTP 426, TOCTOU SHA-256, release pipeline)
│
├── python_worker/                # Python runtime scripts
│   ├── [CLIENT #6] local_runtime_utils.py, separate.py, mel_band_roformer.py, onnx_patcher.py
│   └── [CLOUD #3+#5] ai_daemon.py, vocal_transcribe_align.py, ctc_common.py, ctc_forced_align.py,
│                     ctc_phrase_spotter.py, joint_scorer.py, joint_weights.json, acoustic_onsets.py,
│                     acoustic_repeat_match.py, beat_grid.py, vi_spoken_norm.py, custom_trained_models.json,
│                     benchmark_regression.py, train_joint_scorer.py, sherpa_aligner.py (locked)
│
├── nle_bridge/                   # Adobe Premiere/AE Plugin (.prm) + Named Pipe Frame Server (@napi-rs/canvas)
│
└── out/                          # [BUILD ARTIFACTS — KHÔNG SỬA TAY]
    ├── main/index.js             # Tạo từ electron/main.js
    ├── preload/index.cjs         # Tạo từ electron/preload.cjs
    ├── server/index.mjs          # Bundle từ server/index.mjs qua scripts/build-server.mjs
    ├── server/*.mjs              # Companion modules (proExporter, skiaVideoRenderer, webcodecsMuxer, ...)
    └── renderer/                 # Frontend cũ ĐÓNG BĂNG (index-BMfrwukX.js 1.91 MB — tuyệt đối không sửa tay)
```

---

## 3. Sáu Quy Tắc Kỹ Thuật Bất Biến Của `[NT 30K]` & Joint Viterbi

Mọi thay đổi ở cả bản Dev máy nhà lẫn GPU Cloud Server **BẮT BUỘC** giữ nguyên 100% 6 quy tắc sau:

1. **Nhãn nhận diện `[NT]` trên UI**: Giữ nguyên tên hiển thị `Whisper Large-v3-Turbo [NT]`, `Tự động (Wav2Vec2-VN [NT])`, `Wav2Vec2-VN [NT]`.
2. **KHÔNG truyền `hotwords` hoặc `initial_prompt` (`<|startofprev|>`) vào decoder của `NT_whisper_singing_30k_ct2`**:
   - Khi `_karastudio_is_custom_singing == True`, bắt buộc `eff_hotwords = None` và `eff_initial_prompt = None` (chỉ đọc `hotwords_file` ở tầng ngoài để `infer_hint_language` phát hiện `"vi"`). Truyền prompt vào model singing fine-tune sẽ gây lặp decoder và rớt recall từ `77.4%` xuống `26.4%`.
3. **Lọc nhiễu lấy hơi (`strip_singing_breath_fillers`) ở mức từng từ TRƯỚC khi gom dòng và KHÔNG gán `had_hallucination = True`**:
   - Tránh kích hoạt cắt đôi đệ quy nhầm làm vỡ câu hát.
4. **Khóa an toàn Rubato / Bolero trong Joint Scoring Viterbi Pass 2**:
   - Bắt buộc tắt Pass 2 khi độ tương quan nhịp `rho <= 0.35` (`pass2Used = False`, `delta_beat = 0.0ms`).
   - Giữ công tắc khẩn cấp `KARASTUDIO_JOINT_SCORER=0` để quay tức thời về Pass 1 nếu cần.
5. **Sạch 100% Giấy Phép Thương Mại (Đã xóa toàn bộ framework phi thương mại & GPL-3.0)**:
   - Đã **xóa vĩnh viễn** mã nguồn và nhánh gọi `torchaudio.pipelines.MMS_FA` (`CC-BY-NC-4.0`), `nguyenvulebinh/lyric-alignment` + `vi_spoken_norm.py` (`CC-BY-NC-4.0`), `sherpa_aligner.py` (`CC-BY-NC-ND-4.0`), và `dereverb_mel_band_roformer_anvuew` (`GPL-3.0`).
   - Nhánh tiếng Việt dùng **`NT_wav2vec2_vn_30k_ctc`** (nền Apache 2.0) hoặc fallback `avtanh/wav2vec2-large-xls-r-300m-vietnamese-cv11.0-colab` (Apache 2.0); nhánh tiếng Anh dùng `facebook/wav2vec2-base-960h` (Apache 2.0); tách nhạc & khử vang dùng **MIT** `Mel-Band RoFormer Vocal (ep_3005)` + **MIT** `UVR-MDX` (`Voc_FT`, `Reverb_HQ_By_FoxJoy`).
6. **Chuẩn mã hóa file Windows**:
   - Mọi file `.js`, `.mjs`, `.ts`, `.tsx`, `.json` lưu chuẩn **UTF-8 không BOM (`UTF8Encoding($false)`)**.

---

## 4. Hợp Đồng Giao Tiếp Cloud Server (`/v1/align/submit` & `/v1/align/postprocess`)

### A. `POST /v1/align/submit` (Chạy trọn bộ `#5 [NT 30K]` + `#3 Joint Viterbi / Mashup`)
- **Headers**: `Authorization: Bearer <JWT>`, `X-Device-Hash: <sha256>`, `X-Client-Version: <semver>`
- **Request (`multipart/form-data`, ≤ 10 MB)**:
  - `vocalMp3`: File vocal đã tách Local và nén `MP3 mono 16kHz 64kbps` (~1.2–2.0 MB).
  - `payload` (JSON string):
    ```json
    {
      "mode": "align-lyrics | realign-region | forced-align | detect-section-map",
      "customLyricsText": "lời bài hát gốc (nếu có)",
      "songTitle": "Tên bài hát",
      "options": {
        "language": "auto",
        "ktvLeadMs": 0,
        "regionStart": null,
        "regionEnd": null,
        "alignEngine": "auto"
      }
    }
    ```
- **Response (`200 OK`, khớp 100% schema của UI đóng băng)**:
  ```json
  {
    "ok": true,
    "lyricsLines": [
      {
        "id": "line-1",
        "startTime": 12.34,
        "endTime": 16.78,
        "text": "Câu hát mẫu",
        "actor": "NAM",
        "words": [
          { "text": "Câu", "start": 12.34, "end": 12.71 }
        ]
      }
    ],
    "sectionMap": [],
    "jointMeta": {
      "engine": "NT_30K_JOINT_VITERBI",
      "pass2Used": true,
      "beatRho": 0.72
    },
    "creditsRemaining": 49
  }
  ```

### B. `POST /v1/align/postprocess` (Dành riêng cho khách dùng BYOK `#2` Gemini / ElevenLabs)
- **Request (`application/json`, ≤ 2 MB)**: Gửi `rawTranscriptWords` + `customLyricsText` + `options` (không cần gửi file audio).
- **Response (`200 OK`)**: Trả `lyricsLines` đã qua bộ não `#3` (`mashupAligner` + `sectionMapParser` + `teacher_priors`).

---

## 5. Bảo Mật Nội Bộ Trên Máy Khách (GĐ 2)

1. **`X-App-Token` tự động qua Electron `webRequest`**:
   - Electron Main tạo `API_TOKEN` ngẫu nhiên 32 byte mỗi phiên chạy, truyền qua biến môi trường `KARASTUDIO_API_TOKEN` cho Express.
   - `session.defaultSession.webRequest.onBeforeSendHeaders` tự gắn header `X-App-Token` vào mọi request từ Renderer tới `127.0.0.1:<activePort>` (bao gồm `fetch`, `EventSource`, `<video>`, `<audio>`, `<img>`) mà **không sửa 1 byte nào của UI cũ**.
   - Nếu cổng `3008` bị ứng dụng khác chiếm, Electron tự chọn cổng trống kế tiếp (`3009+`) và gắn `onBeforeRequest` chuyển hướng `127.0.0.1:3008/*` → `127.0.0.1:<activePort>/*`.
2. **Mã hóa BYOK API Keys (`#2`)**:
   - Electron Main dùng `electron.safeStorage.encryptString()` (Windows DPAPI theo tài khoản Windows hiện tại) để bảo vệ master key 32-byte lưu tại `%APPDATA%\KaraStudioAI_Data\.keystore.dpapi`.
   - Express mã hóa `geminiApiKey` và `elevenLabsApiKey` bằng **AES-256-GCM** (`enc:v1:<iv>:<tag>:<ciphertext>`) khi ghi `config.json` và tự động nâng cấp (auto-migrate) key plaintext cũ ngay lần đọc đầu tiên.
3. **Chặn lỗ hổng cục bộ**:
   - `cors()` chỉ chấp nhận origin nội bộ (`null`, `file://`, `http://127.0.0.1:*`, `http://localhost:*`); gỡ bỏ `"Access-Control-Allow-Origin": "*"` khỏi `streamLocalMedia`.
   - `POST /api/config` lọc qua danh sách trắng (`ALLOWED_CONFIG_KEYS`), **cấm tuyệt đối** ghi đè `pythonBinOverride` qua HTTP.
   - `saveConfig()` và `writeIntroPresetsSafe()` ghi nguyên tử (`.tmp` → `renameSync`).
   - `deleteTemplateFile()` khóa nghiêm ngặt chỉ cho xóa file nằm trong `templatesDir`.
   - Toàn bộ log backend ghi xoay vòng 5 MB tại `%APPDATA%\KaraStudioAI_Data\logs\backend.log`.

---

## 6. Đóng Gói Chống Dịch Ngược & Phát Hành Thương Mại (GĐ 5 & GĐ 8 `v1.5.0`)

1. **`electron.utilityProcess.fork()` thay cho `ELECTRON_RUN_AS_NODE=1`**:
   - `electron/main.js` khởi chạy Backend qua `electron.utilityProcess.fork(out/server/utilityBootstrap.cjs)` với `cwd = unpackedRoot` và giao tiếp tắt sạch qua `parentPort`, cho phép khóa cứng Fuse `RunAsNode: false`.
   - `shared/runtimePaths.mjs` tự chuyển đổi đường dẫn `app.asar` → `app.asar.unpacked` cho mọi tiến trình ngoài (`python_worker/separate.py`, `python_worker/local_multilingual.py`, `ffmpeg`, `public/fonts`, `nle_bridge/KaramaxImporter.prm`, `@napi-rs/canvas`).
2. **Bảo vệ `licenseGuard` bằng V8 Bytecode (`licenseGuard.jsc`) & Ghim Khóa Thương Mại**:
   - Ở chế độ `--target=client-commercial`, `esbuild` bật `minifySyntax: true` + hằng biên dịch `__KARAMAX_COMMERCIAL__ = true`, **cắt bỏ hoàn toàn (Dead-Code Elimination)** mọi cổng dev (`KARASTUDIO_DEV_BYPASS_PRO`, `KARASTUDIO_DEV_NO_AUTH`) khỏi cả `index.mjs` lẫn `licenseGuard.jsc`.
   - `scripts/build_release.mjs` nhúng cứng `ED25519_PUBLIC_KEY_PEM` sản xuất và danh sách `PINNED_CLOUD_ORIGINS` trực tiếp vào tệp nhị phân `KMXB` `out/server/licenseGuard.jsc` (`~22.2 KB`), chặn hoàn toàn trò trỏ `cloudApiBaseUrl` sang server giả mạo hoặc thay khóa công khai qua biến môi trường.
3. **Đóng gói `app.asar`, Ký Số Ed25519 `resources/integrity.json`, PE Integrity & Electron Fuses**:
   - Bản thương mại (`npm run build:release` → `J:\AITUDONGHOA.VN\Karamax_Release_Staging`) chỉ giữ `vi.pak` + `en-US.pak`, 5 script Python Local (`local_runtime_utils.py`, `separate.py`, `mel_band_roformer.py`, `onnx_patcher.py`, `local_multilingual.py`), `KaramaxImporter.prm` và `node_modules` tối giản.
   - Mọi tệp nằm ngoài `app.asar` (`app.asar.unpacked/**` — Python scripts, `.prm`, native `.node`) đều được băm SHA-256 và ký **Ed25519** vào `resources/integrity.json`; `server/index.mjs` kiểm tra chữ ký + SHA-256 ngay lúc khởi động và từ chối chạy nếu bất kỳ tệp unpacked nào bị sửa 1 dòng.
   - Nhúng tài nguyên Windows PE `INTEGRITY / ELECTRONASAR` chứa SHA-256 phần header của `resources\app.asar` qua `resedit` và khóa bộ Fuses: `RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `EnableEmbeddedAsarIntegrityValidation=true`, `OnlyLoadAppFromAsar=true`.

---

## 7. Lệnh Build & Kiểm Thử Chuẩn

```powershell
# Build bản Dev máy nhà (đầy đủ server/local + server/brain + electron)
npm run build:dev

# Kiểm tra sạch nhánh Client Thương Mại (brain=0)
npm run check:client

# Đóng gói & kiểm thử bảo mật bản Client Thương Mại (ASAR + V8 bytecode + Fuses)
npm run build:release
npm run verify:release

# Kiểm tra syntax toàn bộ server + electron
node --check out/main/index.js
node --check out/preload/index.cjs
node --check out/server/utilityBootstrap.cjs
Get-ChildItem out/server/*.mjs | ForEach-Object { node --check $_.FullName }

# Kiểm tra Python worker & regression [NT 30K]
& "$env:LOCALAPPDATA\aitudonghoa\shared_models\python_runtime\python.exe" -m py_compile python_worker/*.py
& "$env:LOCALAPPDATA\aitudonghoa\shared_models\python_runtime\python.exe" python_worker/benchmark_regression.py
```
