# Quy Tắc Chỉnh Sửa & Phát Triển Với AI — Karamax (`AI_EDITING_RULES.md`)

> **BẮT BUỘC**: Mọi phiên làm việc (của lập trình viên hoặc bất kỳ AI assistant nào) phải đọc file này cùng `ARCHITECTURE.md`, `UI_UX_GUIDELINES.md` và `CHANGELOG.md` **TRƯỚC KHI** chỉnh sửa bất kỳ dòng code nào trong dự án **Karamax**.

---

## 1. Quy Tắc Bắt Buộc TRƯỚC Khi Sửa

1. **Đọc tài liệu nền**: Đọc `ARCHITECTURE.md`, `AI_EDITING_RULES.md`, `UI_UX_GUIDELINES.md`, và mục mới nhất trong `CHANGELOG.md`.
2. **Tạo nhánh Git riêng**:
   - Không sửa trực tiếp trên nhánh `main` (trừ tác vụ bảo trì có xác nhận).
   - Đặt tên nhánh rõ ràng: `fix/<mo-ta-ngan>` hoặc `feat/<mo-ta-ngan>`.
3. **Phạm vi hẹp — 1 phiên = 1 module / 1 lỗi cụ thể**:
   - Chỉ chạm các file liên quan trực tiếp tới yêu cầu.
   - Không tái cấu trúc lan man sang các module đang chạy ổn định.
4. **Đúng thư mục Source — CẤM SỬA TAY FILE BUILD**:
   - ✅ ĐƯỢC phép sửa: `electron/`, `shared/`, `server/local/`, `server/brain/`, `server/index.mjs`, `renderer_addons/`, `python_worker/`, `installer/`, `docs/`, `scripts/`.
   - ❌ **TUYỆT ĐỐI KHÔNG sửa tay**:
     - `out/server/index.mjs` *(luôn build lại bằng `node scripts/build-server.mjs`)*
     - `out/main/index.js` và `out/preload/index.cjs` *(luôn sửa trong `electron/` rồi build)*
     - `out/renderer/assets/addons/*` *(luôn sửa trong `renderer_addons/` rồi build để tự đồng bộ)*
     - `out/renderer/assets/index-BMfrwukX.js` *(1.91 MB minified — ĐÃ ĐÓNG BĂNG vĩnh viễn)*
     - `Karamax.exe` gốc trong thư mục dev *(chỉ đóng Fuse & PE Integrity lên bản sao `Karamax_Release_Staging` qua `npm run build:release`)*

---

## 2. Quy Tắc Bất Di Bất Dịch Trong Code

1. **Bảo toàn 100% 6 luật cứng của `[NT 30K]` & Joint Viterbi**:
   - Giữ nguyên nhãn UI `[NT]`.
   - **KHÔNG BAO GIỜ** truyền `hotwords` hoặc `initial_prompt` (`<|startofprev|>`) vào decoder của `NT_whisper_singing_30k_ct2` khi `_karastudio_is_custom_singing == True`.
   - Giữ `strip_singing_breath_fillers` chạy ở mức từng từ TRƯỚC khi gom dòng và **KHÔNG** set `had_hallucination = True`.
   - Giữ khóa an toàn Rubato/Bolero (`rho <= 0.35 => pass2Used = False`) và công tắc `KARASTUDIO_JOINT_SCORER=0`.
   - Giữ Commercial License Guard: khóa mặc định `MMS_FA`, `nguyenvulebinh/*`, `sherpa_align` trừ khi `KARASTUDIO_ALLOW_NONCOMMERCIAL=1`.
   - Luôn ghi mọi file `.js`, `.mjs`, `.ts`, `.tsx`, `.json` theo chuẩn **UTF-8 không BOM (`UTF8Encoding($false)`)**.
2. **Giữ ranh giới `server/local/` vs `server/brain/`**:
   - `server/local/` **KHÔNG ĐƯỢC** `import` trực tiếp từ `server/brain/` (ngoại trừ điểm nối chính thức trong `server/index.mjs` được chuyển mạch theo `--target=dev` / `--target=client-commercial`).
   - Đảm bảo `node scripts/build-server.mjs --target=client-commercial` luôn build thành công và đầu ra không chứa bất kỳ mã nguồn nào của `server/brain/`.
3. **Giới hạn độ dài file mới / file tách mới**:
   - Mọi file tạo mới hoặc file vừa tách không vượt quá **500 dòng** (vượt quá cần chia nhỏ theo trách nhiệm rõ ràng).
4. **Bảo mật & Vệ sinh Repo**:
   - **KHÔNG** ghi API key thật (`geminiApiKey`, `elevenLabsApiKey`, token, mật khẩu) vào code, log, hoặc commit Git.
   - **KHÔNG** tạo file sao lưu thủ công (`*.bak`, `*.bak_*`, `backups/`) trong repo — đã có Git quản lý lịch sử và rollback.
   - Mọi thay đổi config hoặc dữ liệu người dùng phải ghi nguyên tử (`.tmp` + `renameSync`) và lọc whitelist đầu vào.
   - Không mở rộng `cors()` ra `*`, không tắt kiểm tra `X-App-Token`, không cho phép HTTP sửa `pythonBinOverride`.
5. **Quy Chuẩn Giao Diện & UX (`UI_UX_GUIDELINES.md`)**:
   - Mọi thành phần UI/CSS mới trong `renderer_addons/` **BẮT BUỘC** dùng hệ token màu `var(--ks-*)` của Karamax (tương thích 3 theme `default` / `darkest` / `medium`), font `Inter / Be Vietnam Pro` (UI) & `JetBrains Mono` (`tabular-nums` cho số/phím tắt), bo góc `2px–3px`, cỡ chữ `10px–12px`.
   - **CẤM** phong cách màu AI lòe loẹt (gradient nhiều màu, neon glow `box-shadow`, nền ám tím, thẻ nổi spam góc màn hình); luôn báo trạng thái qua `statusBanner` sẵn có và dùng `e.code` cho phím tắt để tương thích UniKey.

---

## 3. Quy Tắc Chốt Sổ SAU Khi Sửa

1. **Build lại đầu ra**:
   ```powershell
   node scripts/build-server.mjs --target=dev
   node scripts/build-server.mjs --target=client-commercial --dry-check
   ```
2. **Kiểm tra tự động bắt buộc**:
   - `node --check` cho `out/main/index.js`, `out/preload/index.cjs` và toàn bộ `out/server/*.mjs`.
   - Kiểm tra không có UTF-8 BOM ở mọi file `.js`/`.mjs`/`.json` vừa sửa.
   - Nếu sửa `python_worker/`: chạy `python -m py_compile python_worker/*.py` và `python python_worker/benchmark_regression.py`.
3. **Cập nhật tài liệu**:
   - Thêm 2–3 dòng mô tả vào `CHANGELOG.md` (mục `[Unreleased]` hoặc phiên bản mới).
   - Cập nhật `ARCHITECTURE.md` nếu thêm/sửa endpoint, module, hoặc hợp đồng JSON.
4. **Merge & Gắn Tag SemVer**:
   - Chỉ merge vào `main` sau khi tất cả kiểm tra xanh.
   - Gắn tag theo chuẩn **SemVer**:
     - `vX.Y.Z+1` (Patch): vá lỗi, bảo mật, tối ưu nhỏ.
     - `vX.Y+1.0` (Minor): thêm tính năng mới tương thích ngược.
     - `vX+1.0.0` (Major): thay đổi kiến trúc hoặc giao thức Server/Client.
   - Nếu phát hiện lỗi sau khi phát hành: quay lui tức thời bằng `git checkout vX.Y.Z`.

---

## 4. Kỷ Luật Cập Nhật 3 Tầng Cho Khách Hàng

| Tầng | Khi nào cập nhật? | Lệnh chuẩn | Khách có phải tải lại `.exe`? |
| :--- | :--- | :--- | :--- |
| **Tầng 1 — Cloud AI & Mẫu VIP (`#1,#3,#4,#5`)** | Cải thiện `[NT 30K]`, `joint_weights.json`, `mashupAligner`, Template R2 | `node J:\AITUDONGHOA.VN\Karamax_CloudServer\scripts\sync_brain_from_app.mjs` → Deploy Cloud/RunPod | ❌ **Không** (tự nhận ngay) |
| **Tầng 2 — Gói Tách Nhạc Local (`#6`)** | Cập nhật `ffmpeg`, `python_runtime` CPU hoặc model UVR/RoFormer | `npm run pack:runtime` → Upload `.zip` lên Cloudflare R2 → cập nhật `SHA-256` trên CloudServer | ❌ **Không** (chỉ tải phần đổi) |
| **Tầng 3 — Vỏ App Desktop (`v1.x.x`)** | Sửa UI `renderer_addons/`, Render, Export, Plugin Adobe, Auto-Updater | `npm run release -- --from-cloud-env` (thêm `--sign-ev` khi có Certum EV) → Upload `Karamax_Setup_*.exe` & `release_manifest.json` | ✅ **Có** (tự báo cập nhật, xác thực Ed25519 + SHA-256, giữ nguyên `%APPDATA%\KaraStudioAI_Data`) |

> **Luật cứng phát hành Tầng 3:** Trước khi gửi bản cài mới ra ngoài, **BẮT BUỘC** đạt 100% PASS trên `npm run verify:release` (7/7), `test_phase4_integration.mjs` (6/6), `test_phase6_installer_and_bootstrap.mjs` (5/5) và `test_phase7_autoupdate_and_release.mjs` (5/5). Xem chi tiết tại `docs/RELEASE_AND_DEPLOY_RUNBOOK.md`.
