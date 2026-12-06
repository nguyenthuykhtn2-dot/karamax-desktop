# Sổ Tay Phát Hành & Vận Hành 3 Tầng — Karamax (`RELEASE_AND_DEPLOY_RUNBOOK.md`)

Tài liệu chuẩn hóa quy trình cập nhật **3 tầng độc lập** cho **Karamax Commercial**, đảm bảo không làm gián đoạn khách hàng và có thể quay lui (rollback) trong vài giây.

---

## 1. Tầng 1 — Cập nhật Cloud AI (`#1, #3, #4, #5`) — Không cần khách tải lại app

Áp dụng khi nâng cấp model `[NT 30K]`, tinh chỉnh `joint_weights.json`, cải thiện `mashupAligner` / `ctc_common.py`, hoặc thêm Template VIP.

1. Chạy regression AI trên máy nhà (bắt buộc 4/4 = 100.00% PASS):
   ```powershell
   & "$env:LOCALAPPDATA\aitudonghoa\shared_models\python_runtime\python.exe" "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app\python_worker\benchmark_regression.py"
   ```
2. Đồng bộ sạch não AI sang `Karamax_CloudServer`:
   ```powershell
   node "J:\AITUDONGHOA.VN\Karamax_CloudServer\scripts\sync_brain_from_app.mjs"
   ```
3. Kiểm thử CloudServer trước khi deploy:
   ```powershell
   Push-Location "J:\AITUDONGHOA.VN\Karamax_CloudServer"
   node test/test_control_api.mjs
   node test/test_web_google_auth.mjs
   Pop-Location
   ```
4. Đẩy bản mới lên Production:
   - **Control API:** Deploy `control_api/` (Railway / Fly.io / VPS) với `.env` sản xuất (`DATABASE_URL`, `JWT_SECRET`, `ED25519_PRIVATE_KEY_PEM`, `R2_*`, `SEPAY_API_KEY`, `GOOGLE_CLIENT_*`, `RUNPOD_*`).
   - **GPU Serverless Worker:** Build & push Docker image từ `gpu_worker/runpod/Dockerfile` và gắn Network Volume chứa `[NT 30K]` + `Qwen3-ForcedAligner-0.6B`.

---

## 2. Tầng 2 — Đóng gói & Cập nhật Gói Tách Nhạc Local (`#6`) lên Cloudflare R2

Áp dụng khi cập nhật `FFmpeg` hoặc `python_runtime` CPU rút gọn (~480 MB) cho First-Run Setup Wizard.

1. Đóng gói sạch các file `.zip` (tự động loại bỏ PyTorch/CUDA/Whisper khỏi gói CPU):
   ```powershell
   Push-Location "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app"
   npm run pack:runtime
   Pop-Location
   ```
2. Upload 2 file đầu ra trong `J:\AITUDONGHOA.VN\Karamax_Runtime_Packs_Out\` lên bucket Cloudflare R2:
   - `runtime/v1/ffmpeg-btb-win64.zip`
   - `runtime/v1/python-runtime-cpu-win64.zip`
3. Dán 2 biến `RUNTIME_FFMPEG_SHA256` & `RUNTIME_PYTHON_CPU_SHA256` từ `.env.runtime.snippet` cùng `RUNTIME_CDN_BASE_URL` vào `.env` của `Karamax_CloudServer` rồi reload Control API.

---

## 3. Tầng 3 — Phát hành Vỏ Desktop Mới (`v1.x.x`) & Ký Số Certum EV

Áp dụng khi sửa UI `renderer_addons/`, trình Render/Export, Plugin Adobe, License Guard hoặc Auto-Updater.

### A. Phát hành 1 lệnh (Bản Beta chưa ký EV)
```powershell
Push-Location "J:\AITUDONGHOA.VN\Bypass\KARAOKE MARK\resources\app"
# 1. Nâng version trong package.json và ghi CHANGELOG.md trước
npm run release -- --from-cloud-env
Pop-Location
```
Lệnh trên tự động chạy trọn chuỗi: `build:dev` → `build:release` → `verify:release` (7/7) → `build:installer` (NSIS LZMA Solid) → ký **`release_manifest.json`** bằng **Ed25519 Private Key**.

### B. Phát hành Thương mại Rộng rãi (Có USB Token / Cloud Certum EV Code Signing)
```powershell
$env:KARAMAX_SIGN_THUMBPRINT = "<SHA1_THUMBPRINT_CERTUM_EV>"
$env:KARAMAX_TIMESTAMP_URL   = "http://time.certum.pl"
npm run release -- --from-cloud-env --sign-ev
```
`release_pipeline.mjs` sẽ gọi `signtool.exe sign /fd SHA256 /tr http://time.certum.pl /td SHA256`, xác minh `signtool verify /pa`, tự tính lại SHA-256 sau khi ký và nhúng vào `release_manifest.json` đã ký Ed25519.

### C. Đẩy bản phát hành lên CloudServer / R2
1. Upload `J:\AITUDONGHOA.VN\Karamax_Installer_Out\Karamax_Setup_<ver>.exe` lên R2 theo khóa `releases/v<ver>/Karamax_Setup_<ver>.exe`.
2. Đặt `RELEASE_MANIFEST_FILE` (trỏ tới `release_manifest.json`) hoặc cập nhật `RELEASE_LATEST_VERSION`, `RELEASE_INSTALLER_SHA256`, `RELEASE_INSTALLER_SIZE_BYTES`, và `MIN_CLIENT_VERSION` (nếu cần ép khách nâng cấp tối thiểu với mã HTTP `426`) trong `.env` của `Karamax_CloudServer`.
3. Mọi máy khách đang mở Karamax sẽ tự nhận thông báo **"Bản mới v..."**, xác thực chữ ký **Ed25519 + SHA-256** (2 lần chống TOCTOU) và cài đè giữ nguyên 100% dự án trong `%APPDATA%\KaraStudioAI_Data`.

---

## 4. Quy trình Quay lui (Rollback) khẩn cấp

- **Quay lui mã nguồn Desktop:** `git checkout v1.3.0` (hoặc bất kỳ tag SemVer ổn định nào), sau đó chạy lại `npm run release -- --from-cloud-env`.
- **Dừng phân phối bản cập nhật lỗi:** Trỏ `RELEASE_LATEST_VERSION` / `RELEASE_MANIFEST_FILE` trên `Karamax_CloudServer` về phiên bản ổn định trước đó — không cần can thiệp trên máy khách.
- **Vô hiệu hóa bản Client cũ bị lỗi giao thức:** Nâng `MIN_CLIENT_VERSION` trên `Karamax_CloudServer` → bản cũ sẽ tự nhận HTTP `426 CLIENT_UPGRADE_REQUIRED` và hiển thị hộp thoại nâng cấp bắt buộc.
