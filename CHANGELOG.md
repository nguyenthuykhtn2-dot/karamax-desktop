# Changelog — Karamax

Mọi thay đổi quan trọng của **Karamax** được ghi nhận tại đây theo chuẩn [Semantic Versioning](https://semver.org/).

---

## [1.5.39] - 2026-12-11 (Sửa kẹt khóa "Đang xuất video", tự nhận & khôi phục bản nháp CapCut, kéo-thả file toàn cửa sổ)

- **Dứt điểm lỗi báo kẹt `Đang xuất video` khi bấm tách nhạc / khớp lời AI:** bổ sung theo dõi `cancelledJobs` + `globalCancelEpoch`, dừng ngay vòng retry trong `renderer.mjs` và giữa các đoạn `capcutExporter.mjs` khi bấm **Hủy xuất** (xóa luôn tệp xuất dở, không còn `ffmpeg` chạy ngầm giữ slot), tự hủy tiến trình khi client ngắt kết nối sớm (`!res.writableEnded`), xóa sạch `activeStreamLocks` khi hủy, đặt `server.requestTimeout = 0` và nâng timeout tuyến xuất lên 60 phút.
- **Sửa lỗi cài CapCut PC *sau* Karamax không hiện bản nháp:** `getCapCutDraftRoot()` và `findCapCutExe()` tự đọc `currentCustomDraftPath` / `installDir` từ tệp `globalSetting` và Windows Registry của CapCut; `detectLocalCapCutVersion()` lấy phiên bản từ thư mục `CapCut\Apps\<ver>` khi máy chưa có dự án mẫu; tự tăng `rootMeta.draft_ids`, tự quét đăng ký bù mọi thư mục nháp cũ nằm trong thư mục dự án nhưng bị CapCut reset mất khỏi `root_meta_info.json`, và hiện nhắc tắt/mở lại CapCut nếu CapCut đang chạy lúc xuất.
- **Kéo-thả tệp ổn định hơn (`globalFileDropAddon.js` & `electron/main.js`):** hỗ trợ kéo-thả tệp video/âm thanh vào **bất kỳ vùng nào** trên cửa sổ Karamax (chuyển tiếp thẳng sự kiện gốc tới `VideoPreviewPlayer` giữ nguyên đường dẫn tệp) và chặn điều hướng `file://` ngoài `renderer/index.html` khi thả trượt khỏi khung xem trước.

---

## [1.5.38] - 2026-12-11 (Tăng tốc xuất video MP4 2K/4K NVENC & xuất Alpha CapCut PC)

- Sửa triệt để lỗi đóng băng thông tin phần cứng (`hwProfile`) sau khi tải FFmpeg qua Setup Wizard và lỗi timeout probe ngắn trên máy mới (nâng `schemaVersion: 3`, timeout `12s`, kiểm tra encode H.264 thật và tự cập nhật trực tiếp trước khi xuất).
- Tăng tốc xuất video MP4 2K/4K 60fps lên ~2,8×–3× nhờ chuyển pipe lớp chữ sang `yuva420p` (`overlay=format=yuv420`, không rung giật chữ), tối ưu preset NVENC single-pass cho mức **Đề xuất** / **Thấp hơn** (giữ `hq + multipass` ở **Cao hơn**), mở đa luồng `libx264 veryfast` khi chạy CPU, bật giải mã phần cứng `d3d11va` kèm tự fallback decode mềm giữ nguyên GPU encoder, tách logo ảnh tĩnh về FFmpeg và hiển thị rõ nhãn `[encoder]` ngay trên thanh tiến trình.
- Tăng tốc mạnh **Xuất sang CapCut** (`Alpha QTRLE` & `Alpha ProRes 4444`) bằng cách tự cắt dải chữ gọn theo từng đoạn kèm căn đúng `clip.transform.y` (giữ full khung đoạn 1 khi bật Intro Card), bỏ `-movflags +faststart` ghi thừa file cục bộ, xuất thẳng `argb_premul` cho `QTRLE`, tối ưu cờ `prores_ks`, nâng và tái dùng chung worker pool xuyên suốt các đoạn.

---

## [1.5.37] - 2026-12-10 (Hỗ trợ 2 thiết bị cùng lúc & Bảng chọn đăng xuất khi đăng nhập máy thứ 3)

- Hỗ trợ đăng nhập cùng lúc tối đa **2 thiết bị** trên tất cả các gói tài khoản.
- Tự động hiện bảng **Đã đạt giới hạn 2 thiết bị** khi đăng nhập trên thiết bị thứ 3 (qua Google/Web, Email hoặc khi mở lại app), cho phép chọn **Đăng xuất máy này** và kích hoạt ngay máy hiện tại.
- Hiển thị số thiết bị `X/2` và thời gian hoạt động gần nhất trong mục **Tài khoản & Bản quyền**.

---

## [1.5.30] - 2026-12-09 (Sóng Vocal Chuyên Nghiệp Chuẩn Flat-Dark Premiere Teal, RGB 3 Dải Tần, Đường Cao Độ Pitch F0 & Bắt Dính Onset ±15ms)

### Giao diện & Công cụ căn nhịp Timeline
- **Chế độ hiển thị sóng giọng hát đa tầng chuẩn phòng thu (`vocalWaveformAddon.js`, `vocalWaveformDsp.js`, `vocalWaveformAddon.css`)**:
  - Thêm nút **`Sóng Vocal ▾`** theo đúng phong cách phẳng Flat-Dark Workstation (`#14161A / #298C82 / #46BDB0 / #B5CFE6` — **Phương án A: Premiere Teal & Slate**, không hiệu ứng neon chói) ngay cạnh `Dính chữ` / `Phổ âm` trên thanh Timeline.
  - **Sóng Vocal (Chồng Beat mờ)**: áp dụng Noise Gate `-45dB` (làm phẳng sạch khoảng nghỉ/lấy hơi) + nén phi tuyến `|x|^0.45` (nổi rõ đuôi ngân nhỏ), phân 2 tầng Peak/RMS xanh ngọc trầm, tô bạc xanh băng cho âm bật phụ âm (`s, t, h, ch`), nền Beat mờ phía sau và dải hoạt động phẳng `3px` dưới đáy sóng. Tự động chuyển sang chế độ **RGB 3 dải tần** khi bài chưa tách Beat.
  - **Sóng màu RGB (3 dải tần Studio Matte)**: lọc 3 dải Biquad IIR thời gian thực trong Web Worker (Bass `<250Hz`, Giọng hát Mid `300Hz–3.5kHz`, Phụ âm High `>3.6kHz`) giúp nhìn rõ tiếng hát ngay cả khi chưa tách nhạc.
  - **Đường cao độ Pitch (F0)**: ước lượng cao độ YIN mượt trong Web Worker (`~84ms` cho trọn bài 4 phút!) vẽ khối nốt mờ + đường giai điệu `1.8px`, hỗ trợ đặc biệt cho nhạc Bolero ngân dài & luyến láy.
  - **Vạch bắt dính Onset (`±15ms`)**: tự động phát hiện đầu âm tiết, vẽ vạch gióng nét đứt mảnh chiếu thẳng xuống hàng chữ và hỗ trợ **hít nam châm `±15ms`** khi kéo mép chữ/dịch câu trên Timeline (giữ phím `Alt` để tắt tạm bắt dính khi cần chỉnh tự do).
  - Tương thích hoàn toàn với chế độ **Phổ âm (`Spectrogram`)**, **Zoom/Cuộn 60fps** và hoàn tác **`Ctrl+Z`**.

---

## [1.5.29] - 2026-12-09 (Kéo Đèn Báo Nhịp 120fps Không Giật, Vá Toàn Bộ Thông Số Thẻ Tiêu Đề & Bộ Tùy Chỉnh Viền Stroke Đầy Đủ)

### Thẻ Tiêu Đề (Intro Card — Preview, WebCodecs & Skia Export đồng nhất 1:1)
- **Vá triệt để toàn bộ thông số điều chỉnh không ăn trên đủ 12/12 mẫu (`introCardEngine.js`)**:
  - **Cỡ chữ tiêu đề (`60–165%`), Cỡ chữ phụ (`60–165%`) & Giãn chữ (`-4..24 px`)**: khắc phục lỗi bị nén ngược về cỡ cũ trên tên bài hát dài/Liên Khúc — nay chữ tiêu đề tăng giảm kích thước rõ rệt theo đúng tỉ lệ và tự co ngang tinh tế để không tràn khung, đồng thời dải nền (`Xanh Lá KTV`, `Gạch Chéo Đỏ Đen`,...) tự giãn cao tương ứng.
  - **Tỷ lệ tổng thể & Giãn cách dòng (`-24..48 px`)**: nới trần chiều rộng khung hình để phóng to không bị khựng sớm, đồng thời áp dụng giãn/thu dòng cả chiều dương lẫn chiều âm và khoảng cách giữa các tầng thanh tiêu đề.
  - **100% 8 ô màu sắc, Ánh sáng lướt, Hiệu ứng Quét rèm chéo, Nhãn/Logo tròn & Phông VNI/TCVN3**: nối đủ mọi màu bị bỏ qua (`accentColor2` trên `Đỏ Hoàng Kim`, `Kính Mờ 3D`, `Cổ điển`; `accentColor`/`accentColor2`/`badgeTitle` trên `Hồng Tím Bolero`; `channelColor` + dải kênh trên `Gạch Chéo Đỏ Đen`; `secondaryColor` + `Ánh sáng lướt` + `Quét rèm chéo` trên `Basic Tinh Gọn` & `Cổ điển`; hiện đủ dòng kênh trên `Kính Mờ 3D`; hỗ trợ logo bìa tròn trên đủ 12 mẫu và chuẩn hóa mã chữ VNI/TCVN3 cho chữ phụ).
- **Bộ tùy chỉnh thông số Viền chữ tiêu đề (Stroke) chuyên sâu (`introCardProAddon.js`, `introCardEngine.js`)**: tự động hiển thị ngay dưới mục *Phông chữ & Kiểu chữ* khi tiêu đề đang có viền, cho phép bật/tắt viền (`Stroke`), chỉnh **Độ dày viền (`0–24 px` đồng bộ 2 chiều với `%`)**, **Kiểu góc viền** (*Bo tròn / Góc nhọn / Vát cạnh*), **Màu & Độ rõ viền (`0–100%`)**, **Viền kép lớp thứ 2 (`0–16 px` + màu riêng)**, **Đổ bóng / Phát sáng viền (`Blur`, `Lệch Y`, màu bóng)** kèm nút khôi phục nhanh về viền mẫu.

### Hiệu năng thao tác (120fps GPU Compositing)
- **Dịch chuyển Đèn báo nhịp mượt 120fps tuyệt đối (`smoothColorPicker.js`)**: khi kéo `Lệch vị trí X/Y`, `Khoảng cách` hoặc `Cỡ` đèn báo nhịp, tọa độ `translate3d` / `scale` và `gap` được đẩy trực tiếp lên lớp GPU của `[data-countdown-banner]` với **0 lượt re-render React trong lúc kéo**, chỉ chốt đúng 1 lần duy nhất khi thả chuột (khắc phục triệt để tình trạng khựng 5–10 FPS trước đó).
- **Tối ưu toàn bộ thanh kéo thông số khác**: hạ độ trễ gộp sự kiện từ `45–140 ms` xuống `16–52 ms` trực tiếp trên `requestAnimationFrame` (bao gồm cả các thông số thẻ tiêu đề).

---

## [1.5.28] - 2026-12-09 (Gói Miễn Phí: 5 Bài/Ngày 1080p Không Watermark, Bài 6–7 Có Watermark, Giới Hạn Cứng 7 Bài/Ngày)

### Chính sách Bản quyền & Giới hạn hằng ngày
- **Chính sách xuất video 2 tầng theo ngày cho tài khoản Miễn phí (`entitlementPolicy.mjs`, `accountStore.mjs`, `licenseGuard.mjs`, `export.mjs`, `accountPaywallModal.js`)**:
  - **5 bài đầu/ngày (bài 1–5):** được xuất video MP4 `1080p · 30fps` **sạch không hình mờ Karamax** (kể cả sau khi chạy AI Sync; nếu bật hiệu ứng Pro vẫn có nút gỡ hiệu ứng về 1080p sạch).
  - **Sau 5 bài (bài 6–7):** chuyển sang xuất MP4 `1080p · 30fps` **có hình mờ Karamax**.
  - **Giới hạn cứng 7 bài/ngày (từ bài thứ 8 trở đi):** khóa cứng không cho tạo/xuất video & chạy AI thêm trong ngày (`HTTP 429`), đồng bộ cả máy chủ PostgreSQL lẫn bộ đếm mã hóa cục bộ DPAPI (chống tắt mạng lách giới hạn).
- **Khóa chặt 100% các đầu ra còn lại về gói Pro**: xuất 2K/4K, 60fps, Alpha/Chroma phông xanh, Intro/Hòa trộn/Phổ sóng/Mẫu VIP, **mọi lần lưu tệp dự án `.ksproj`**, xuất Adobe Premiere/AE (`.kmx`/`.kax`/`.ass`), xuất CapCut PC và Xuất hàng loạt.

---

## [1.5.27] - 2026-12-09 (Tự Động Kích Hoạt Pro Tức Thì Khi Chuyển Khoản VietQR & Làm Rõ Nhãn Dùng Ngoại Tuyến)

### Trải nghiệm người dùng & Thanh toán
- **Tự động nâng cấp & gia hạn Karamax Pro ngay sau khi chuyển khoản VietQR (`accountPaywallModal.js`, `accountPaywallAddon.js`, `accountRoutes.mjs`)**: bỏ hẳn nút bấm xác nhận thủ công *"Tôi đã nâng cấp"*; khi mở mã VietQR, phần mềm tự động lắng nghe trạng thái thanh toán nhẹ mỗi 3 giây (kèm kiểm tra tức thì khi quay lại cửa sổ Karamax) và duy trì bộ theo dõi nền 3 phút ngay cả khi người dùng đóng hộp thoại sớm — tự động bật biểu tượng **PRO** và mở khóa toàn bộ tính năng ngay khi tiền vào ngân hàng.
- **Làm rõ nhãn "Dùng ngoại tuyến — Tối đa 7 ngày" (`accountPaywallUi.js`)**: đổi nhãn *"Chế độ Offline: Còn 7 ngày"* thành *"Dùng ngoại tuyến: Tối đa 7 ngày"* kèm chú thích giải thích khi di chuột, tránh hiểu nhầm với hạn sử dụng gói Pro.

---

## [1.5.26] - 2026-12-09 (Chuyển Tên Miền Chính Thức `api.karamax.vn` Sau Cloudflare & Thanh Toán VietQR TPBank)

### Hạ tầng & Kết nối Cloud
- **Chuyển mặc định Cloud API & CDN tải Gói Tách Nhạc sang tên miền chính chủ `https://api.karamax.vn`** (`accountStore.mjs`, `runtimeProbe.mjs`, `release_integrity.mjs`, `release_pipeline.mjs`): toàn bộ lưu lượng kết nối máy chủ, cập nhật phần mềm và tải runtime đi qua lớp bảo vệ Cloudflare Proxy + mã hóa HTTPS Full (strict) + HSTS, tự động nâng cấp địa chỉ máy chủ cho các máy đã cài bản trước mà không cần cấu hình lại.
- **Tích hợp sẵn luồng thanh toán VietQR TPBank + SePay tự động** qua `/v1/meta`: hiển thị trực tiếp mã QR động TPBank kèm nội dung kích hoạt `KMX...` trong hộp thoại Nâng cấp Pro.

---

## [1.5.25] - 2026-12-09 (Tối Ưu Mượt Mà Toàn Diện: Kéo Số Thuộc Tính, Kéo/Zoom Video 120fps, Hiệu Ứng Chạy Nhạc & Bộ Quét DOM)

### Tối ưu hiệu năng
- **Kéo số trực tiếp (`.ks-scrubber-val`) siêu mượt (`smoothColorPicker.js`, `studioControlsAddon.js`)**: áp dụng cơ chế gom luồng cập nhật store thích ứng theo ngân sách khung hình cho toàn bộ ô kéo thông số (Cỡ chữ, Độ dày viền, Bóng đổ, Khoảng cách, Tọa độ, Bù nhịp...), hiển thị con số tức thì 0ms tại chỗ và chốt giá trị cuối chính xác tuyệt đối ngay khi thả chuột (giảm ~96% số lần render React & tuần tự hóa toàn bộ lời bài hát khi đang kéo).
- **Kéo vị trí & Thu phóng Video 120fps không giựt (`videoTransformAddon.js`)**: áp dụng trực tiếp CSS `translate3d` / `scale` lên phần tử video, thanh trượt và nhãn tọa độ trong suốt quá trình kéo chuột trên khung xem trước, kéo số X/Y hoặc kéo thanh Zoom % — chỉ ghi vào React store đúng 1 lần duy nhất khi thả chuột, xóa sổ hoàn toàn khựng khung hình.
- **Triệt tiêu quét thừa khi phát nhạc (`effectsBlendFixAddon.js`)**: bỏ qua hoàn toàn các nhịp `currentTime` 12.5Hz khi không có hiệu ứng hòa trộn / chuyển cảnh / tách viền đang bật, và chỉ kích hoạt vòng lặp xử lý đúng khi có hiệu ứng cần dựng hoặc dọn dẹp trạng thái cũ.
- **Làm mượt kéo thời gian Intro & khóa chặt các `MutationObserver` toàn tài liệu (`introCardProAddon.js`, `fileMenuAddon.js`, `topMenusAddon.js`, `exportModeDropdownAddon.js`, `studioControlsAddon.js`, `templateBrowserAddon.js`, `projectTabsDropdownAddon.js`)**: gom tần số cập nhật khi kéo thời gian Intro (60ms + chốt ngay khi nhả chuột) và chặn kích hoạt thừa trên 7 bộ theo dõi DOM khi không có phần tử mới thực sự xuất hiện.

---

## [1.5.24] - 2026-12-09 (Tối Ưu Mượt Mà Bộ Chọn Màu & Giảm Tải DOM Observer)

### Tối ưu hiệu năng
- **Khắc phục triệt để tình trạng giựt/khựng khi kéo chọn màu (`smoothColorPicker.js`, `brandOverride.js`, `studioControlsAddon.js`)**: gom luồng sự kiện kéo màu tần số cao (125–250Hz) theo ngân sách khung hình thích ứng (giảm >95% lần dựng lại thừa của 6 bảng giao diện & tuần tự hóa toàn bộ lời bài hát), cập nhật tức thì ô xem trước màu trong 0ms để vòng chọn màu lướt mượt mà và chốt chính xác 100% mã màu cuối cùng khi thả chuột.
- **Tối ưu các bộ theo dõi DOM (`brandOverride.js`, `proDiamondBadgesAddon.js`, `helpModalsAddon.js`, `shortcutsAddon.js`, `razorToolAddon.js`, `regionRealignAddon.js`)**: bỏ theo dõi thuộc tính `value` trên toàn cây DOM và gom chu kỳ quét theo khung hình khi thực sự có phần tử mới, triệt tiêu quét DOM thừa lúc chỉnh thuộc tính.

---

## [1.5.23] - 2026-12-09 (Sửa Lỗi Chồng Lớp Hộp Thoại Phím Tắt Với Thanh Timeline & Thanh Tài Khoản)

### Sửa lỗi
- **Sửa triệt để lỗi thanh đầu phát Timeline (`z-40`) và thanh Tài khoản (`#kmx-account-bar-host`) chồng lên trên hộp thoại `Bảng phím tắt nhanh — Karamax` (`brandOverride.js`)**: nâng ngữ cảnh xếp chồng (`stacking context`) của thanh MenuBar chứa hộp thoại và toàn bộ `.ks-modal-backdrop` lên `z-index: 10050` (cùng phân tầng chuẩn `10060 / 10080` cho các hộp thoại con).
- **Cố định chiều cao hợp lý theo màn hình cho `Bảng phím tắt nhanh` (`helpModalsAddon.css`)**: đặt `height: min(680px, calc(100vh - 56px))` để tiêu đề đầu hộp thoại và chân nút `Đóng` luôn hiển thị trọn vẹn giữa màn hình trên mọi độ phân giải, chỉ cuộn phần danh sách phím tắt bên trong.

---

## [1.5.22] - 2026-12-09 (Tùy Chỉnh Phím Tắt & Quản Lý Nhiều Bộ Phím Tắt Riêng)

### Tính năng mới
- **Tùy chỉnh toàn bộ phím tắt trực tiếp trong `Bảng phím tắt nhanh — Karamax` (`keymapEngine.js`, `shortcutsModalUi.js`, `helpModalsAddon.js`, `brandOverride.js`, `electron/main.js`)**: bấm trực tiếp vào ô phím tắt bất kỳ để ghi tổ hợp phím mới (`Ctrl / Alt / Shift + phím` hoặc phím đơn), nhấn `Backspace` để gỡ phím, khôi phục nhanh từng phím (`↺`) hoặc toàn bộ bộ phím.
- **Tạo & quản lý nhiều bộ phím tắt tùy chỉnh riêng**: tích hợp sẵn 2 bộ chuẩn (**Karamax Mặc định** & **Premiere / CapCut Pro**), hỗ trợ **Tạo bộ mới** (tùy chọn kế thừa từ bộ đang chọn), **Nhân bản**, **Đổi tên**, **Xóa**, lọc nhanh tab **Đã sửa**, và **Xuất / Nhập tệp JSON** để sao lưu sang máy khác.
- **Phát hiện xung đột thông minh & Ánh xạ tức thì**: tự động cảnh báo khi trùng phím và cho phép **Hoán đổi 2 phím** hoặc **Ghi đè** chỉ với 1 bấm; mọi phím tắt mới có hiệu lực ngay lập tức trên toàn bộ phần mềm (bao gồm cả `Ctrl+W`, `Q/W`, `J/K/L`, `B/V`, `Ctrl+B/G`, `I/O`...) mà không ảnh hưởng tới gõ lời hay chế độ Ghi nhịp thủ công.

---

## [1.5.21] - 2026-12-09 (Gói Tách Nhạc Local Chuẩn Clean-PC, Cloud AI Multipart Async + Retry Backoff & VietQR Nâng Cấp Pro)

### Cải tiến thương mại & Hạ tầng
- **Gói Tách Nhạc Local sạch cho máy trắng (`pack_runtime_zips.mjs`, `runtimeProbe.mjs`)**: đóng gói trọn bộ `ffmpeg-btb-win64.zip` (164.9 MB) & `python-runtime-cpu-win64.zip` (81.4 MB, thuần CPU ONNX Runtime 1.30 + NumPy + SciPy + SoundFile, loại bỏ hoàn toàn rác CUDA), kiểm chứng tách nhạc UVR-MDX thực tế trên môi trường cô lập và cập nhật mã SHA-256 + liên kết HTTPS hỗ trợ HTTP 206 Range.
- **Nâng cấp kết nối Cloud AI `/v1/align/submit` sang `multipart/form-data` nhị phân + `jobId` bất đồng bộ + Retry Exponential Backoff (`cloudTransport.mjs`, `cloudAlignClient.mjs`, `accountRoutes.mjs`)**: bỏ hoàn toàn +33% dung lượng Base64, tách nộp yêu cầu (`202 Accepted` kèm `Idempotency-Key`) và theo dõi tiến trình (`GET /v1/align/jobs/:jobId`) miễn nhiễm lỗi timeout 100 giây khi chạy sau Cloudflare / tên miền `api.karamax.vn`, tự động thử lại có giãn cách khi mạng Wi-Fi chập chờn.
- **Bổ sung bộ chọn 3 gói & mã VietQR trực tiếp trong hộp thoại Nâng cấp Karamax Pro (`accountPaywallModal.js`, `accountPaywallAddon.css`)**: hỗ trợ chọn nhanh gói 1 Tháng (99k) · 3 Tháng (249k) · 1 Năm (790k), tự động sinh ảnh mã VietQR theo đúng số tiền và mã đơn hàng `KMX...` để quét thanh toán & mở khóa Pro tự động.

---

## [1.5.20] - 2026-12-09 (Biểu Tượng Logo Karamax Cho Tệp Dự Án & Tệp Xuất, Sửa Thứ Tự Hộp Thoại & Căn Giữa Nút)

### Cải tiến & Sửa lỗi
- **Gắn biểu tượng logo Karamax cho toàn bộ tệp dự án & tệp xuất (`karamax.nsi`, `electron/main.js`)**: tự động đăng ký định dạng tệp `.kmx` (Tệp phụ đề Karamax), `.ksproj` (Dự án Karamax) và `.kstpl` (Mẫu giao diện Karamax) với icon Equalizer-K chuẩn Windows 6 kích thước trong File Explorer, tự làm mới Shell Icon Cache ngay sau khi cài đặt / khởi chạy.
- **Sửa lỗi hộp thoại `Phím tắt & Chuột ghi nhịp` bị ẩn sau hộp thoại `Thiết lập ghi nhịp thủ công` (`brandOverride.js`)**: nâng lớp xếp chồng (`z-index`) của hộp thoại con lên trên hộp thoại cha.
- **Căn giữa chuẩn chữ trong nút `Cập nhật` & hộp thoại `Gói tách nhạc Local` (`autoUpdateAddon.css`, `setupWizardAddon.css`)**: sửa lỗi chữ bị lệch lên trên do thiếu căn giữa dọc trên nút `inline-flex`.

---

## [1.5.19] - 2026-12-08 (Tinh Gọn Kim Cương Pro, Sửa Co Viền Ô Màu & Chuẩn Hóa Quản Lý Bộ Nhớ Đệm Cache)

### Sửa lỗi & Cải tiến giao diện
- **Chuẩn hóa hộp thoại Quản lý bộ nhớ đệm (`brandOverride.js`, `topMenusAddon.js`)**: thay thế toàn bộ thuật ngữ thô "mồ côi / Temp Storage" bằng ngôn ngữ chuyên nghiệp (`Quản lý bộ nhớ đệm (Cache)`, `Xóa toàn bộ Cache`, `Cache cũ > 7 ngày`, `Cache không còn dùng`) và ẩn hoàn toàn đường dẫn thư mục hệ thống phía dưới tiêu đề.
- **Sửa lỗi bị cắt mất ô màu thứ 4 (màu đen) và cây bút hút màu khi co hẹp khung Thuộc tính (`workspaceSplitterAddon.css`)**: tự động xếp gọn các cặp `[ô màu + cây bút]` trong `Màu từng đèn` thành lưới 2×2 thẳng hàng khi thu hẹp khung (vẫn trải ngang 1 hàng khi mở rộng), tăng độ rõ viền ô màu đen trên nền tối và cho phép nhãn dài (`Sang khổ mới`) tự xuống dòng không bị cắt chữ.
- **Tinh gọn biểu tượng kim cương Pro (`proDiamondBadgesAddon.js`)**: chỉ hiển thị ở các mục tính năng lớn (Menu Công cụ, Menu Tệp → Xuất, nút chính tab Tự động, 3 nhóm lớn ở Thuộc tính, nút chính Xuất sang CapCut), loại bỏ kim cương thừa ở các mục con và nhãn dropdown để giao diện thoáng mắt.

---

## [1.5.18] - 2026-12-08 (Giới Hạn Dùng Thử Miễn Phí 3 Ngày · 5 Bài/Ngày & Tinh Chỉnh Icon Kim Cương Pro)

### Chính sách Bản Miễn phí & Giao diện Pro
- **Áp dụng giới hạn tài khoản Miễn phí — Dùng thử 3 ngày, tối đa 5 bài hát/ngày**: đồng bộ cả Máy chủ Cloud lẫn ứng dụng Desktop (`licenseGuard`, `cloudAlignClient`, `accountPaywallUi`), hiển thị rõ số bài đã dùng trong ngày (`X / 5 bài`) và số ngày dùng thử còn lại (`Còn X / 3 ngày`) trong hộp thoại Tài khoản; tự động khóa tính năng và mời nâng cấp Karamax Pro khi hết hạn 3 ngày hoặc chạm mốc 5 bài/ngày.
- **Hoàn thiện độ chính xác biểu tượng kim cương Pro (`proDiamondBadgesAddon`)**: bổ sung kim cương cạnh `AI Tách Beat & Tạo Sub Tự Động`, `Phụ đề Karamax (.KMX)`, `Phụ đề chuẩn (.ASS/.LRC/.SRT)`, `Căn nhịp vùng`, và loại bỏ hiển thị nhầm ở nhãn `Chức năng xuất` / `Tên dự án` khi đang ở chế độ Xuất Video cơ bản.

---

## [1.5.17] - 2026-12-08 (Icon Kim Cương Tính Năng Pro & Watermark Grid Chạy Liên Tục Bản Free)

### Cải tiến thương mại & Giao diện
- **Gắn biểu tượng kim cương nhỏ cạnh toàn bộ tính năng trả phí (`proDiamondBadgesAddon`)**: đánh dấu rõ ràng các tính năng Karamax Pro trên thanh menu (Xuất phụ đề `.KMX`/`.ASS`, Plugin Adobe, Tạo Sub AI, Ép nhịp vùng chọn), bảng Thuộc tính (Intro, Phổ sóng nhạc, Thanh tiến độ, Đồng hồ, Hòa trộn, Nảy chữ, Chuyển cảnh), tab Tự động (Khớp phụ đề AI), tab Xuất tệp (CapCut, 2K/4K, 60fps, Alpha/ProRes) và khu vực nâng cấp.
- **Nâng cấp Watermark xuất video bản Free (`freeWatermarkGrid.mjs`)**: thay thế nhãn tĩnh góc phải bằng 2 lớp lưới watermark mờ nhẹ (22% & 17%) xoay góc xen kẽ, tự động chạy ngược chiều liên tục kèm gợn dọc xuyên suốt toàn khung hình video.

---

## [1.5.16] - 2026-12-08 (Sửa Chuẩn Icon Windows Desktop / Shortcut & Tự Làm Mới Cache Icon)

### Sửa lỗi
- **Chuẩn hóa tệp `karamax.ico` theo định dạng lai 32-bit DIB BMP (16/24/32/48/64px) + PNG (256px)**: khắc phục triệt để tình trạng Windows Explorer / Desktop shortcut hiển thị lại biểu tượng mặc định thay vì icon Equalizer-K mới.
- **Tự làm mới Icon Cache của Windows khi cài đặt/nâng cấp (`karamax.nsi`)**: gắn trực tiếp biểu tượng `karamax.ico` cho shortcut Desktop & Start Menu và gọi `SHChangeNotify` / `ie4uinit -show` để đổi icon tức thì không cần khởi động lại máy.

---

## [1.5.15] - 2026-12-08 (Sửa Kết Nối Máy Chủ Cloud Thương Mại & Thanh Kéo Giãn Khung Làm Việc Mảnh)

### Sửa lỗi & Cải tiến
- **Sửa triệt để lỗi kết nối máy chủ `http://127.0.0.1:4000` trên bản thương mại**: ghim mặc định địa chỉ máy chủ sản xuất `https://161-248-146-167.sslip.io` trong quy trình đóng gói, tự động bỏ qua mọi địa chỉ loopback cũ lưu trên máy khách và bổ sung kiểm duyệt kết nối Cloud tự động trong bước kiểm tra phát hành.
- **Nâng cấp thanh kéo giãn kích thước khung làm việc (`workspaceSplitterAddon`)**: thiết kế lại đường chia khung Lời / Màn hình / Thuộc tính / Timeline thành đường mảnh 1px tinh gọn với vùng bắt chuột 9px rộng rãi, sáng viền xám bạc 2px mượt mà khi rê chuột và kéo thả.

---

## [1.5.14] - 2026-12-08 (Màn Hình Khởi Động Nổi Không Viền & Đồng Bộ Toàn Diện Nhận Diện Karamax)

### Nhận diện thương hiệu & Giao diện
- **Màn hình khởi động Splash Screen nổi không viền (`splash.html`)**: hiển thị logo **Karamax — AI Karaoke Workstation** tách nền trong suốt lơ lửng trực tiếp trên màn hình Desktop ngay khi mở app, hiệu ứng hiện dần và tự ẩn mượt khi giao diện chính sẵn sàng.
- **Đồng bộ 100% Icon & Banner Karamax mới**: cập nhật đồng nhất biểu tượng Equalizer-K trên file thực thi `Karamax.exe`, thanh tiêu đề cửa sổ, hộp thoại Đăng nhập / Tài khoản / Cập nhật, cùng banner dọc & thanh tiêu đề bộ cài đặt Windows (`Karamax_Setup`).
- **Tinh gọn hộp thoại Giới thiệu Karamax**: gỡ bỏ 4 ô mô tả tính năng dư thừa, thay bằng banner thương hiệu Karamax mới sắc nét cùng thông tin phiên bản gọn gàng.

---

## [1.5.13] - 2026-12-08 (Nghe Thử Vùng Chọn Thông Minh, Dọn Gọn Bảng Tài Khoản & Cập Nhật)

### Cải tiến giao diện & Trải nghiệm
- **Nâng cấp hộp thoại Căn chỉnh nhịp vùng chọn (`regionRealignAddon`)**: thêm thanh **Nghe đoạn chọn** phát trọn từ mốc Bắt đầu đến Kết thúc rồi tự dừng kèm thanh tiến trình tua nhanh, phím `Space`, và cặp nút tinh chỉnh `±0.5s` (giữ `Shift` để chỉnh `±0.1s`) thay cho nút Lấy Playhead bị vướng hộp thoại.
- **Dọn gọn bảng Tài khoản trên bản thương mại**: ẩn công tắc thử nghiệm nội bộ và cấu hình URL máy chủ nâng cao trên bản khách hàng (chỉ giữ trạng thái `Karamax Cloud sẵn sàng`), đồng thời bỏ hậu tố `(win32)` thừa cạnh tên thiết bị.
- **Gỡ nút Lưu mẫu dư cạnh ô chọn Mẫu**: giữ lại đúng bộ điều khiển gọn (Chọn mẫu · Thư viện · Tạo mẫu mới) trên thanh tiêu đề thuộc tính.
- **Nâng cấp Thư viện mẫu cấu hình (`templateBrowserAddon`)**: ẩn đường dẫn thư mục nội bộ và 2 nút Đổi thư mục / Mở Explorer dư thừa; thay ô xem trước tĩnh bằng hiệu ứng chạy chữ karaoke trực quan thời gian thực cho toàn bộ mẫu theo đúng font khách hàng đang dùng, đồng thời giữ nguyên font hiện tại khi áp dụng mẫu có sẵn.
- **Tối giản hộp thoại Cập nhật phần mềm**: hiển thị thông báo ngắn gọn, thân thiện thay vì liệt kê chi tiết kỹ thuật nâng cấp.

---

## [1.5.12] - 2026-12-08 (Sửa Triệt Để Canh Nhịp Đa Ngữ Qwen3 & Nhận Diện Offline 99 Ngôn Ngữ)

### Sửa lỗi & Cải tiến AI
- **Sửa lỗi lệch 15 giây của Karamax Sync Global (Qwen3-ForcedAligner-0.6B)**: sửa sai đơn vị ms→giây khi áp dụng độ sớm KTV, khôi phục canh nhịp từng âm tiết chuẩn xác trên cả 11 ngôn ngữ quốc tế (Anh, Trung, Nhật, Hàn, Pháp, Đức, Tây Ban Nha, Ý, Bồ Đào Nha...).
- **Sửa phân luồng ngôn ngữ Pháp / Âu & đồng bộ tham số `ctcAlignEngine`**: không còn nhận nhầm lời tiếng Pháp/Âu có dấu thành tiếng Việt; truyền đúng lựa chọn `qwen3_global` và `large-v3` từ máy khách lên máy chủ.
- **Nâng cấp AI Đa ngữ Offline (`local_multilingual.py`)**: hỗ trợ chọn đúng `Large-v3`, chống ảo giác YouTube khi quét vùng chọn bằng đệm đầu câu, sửa vỡ dấu thanh tiếng Thái và gộp dấu câu CJK.
- **Báo đúng nhãn thiết bị CPU/CUDA khi tách nhạc MDX (`separate.py`)**: phản ánh đúng thiết bị chạy thực tế khi ONNX Runtime chuyển sang CPU.

---

## [1.5.11] - 2026-12-08 (Tự Tắt Tua Nhanh/Chậm J/K/L Khi Chuyển Tab Dự Án)

### Sửa lỗi
- **Tự tắt chế độ tua J/K/L & đặt lại tốc độ 1.0x khi chuyển tab dự án**: khi chuyển sang dự án khác, tự động dừng tua đi/lùi, tạm dừng phát và đặt lại tốc độ phát về 1.0x trên cả tab cũ lẫn tab mới.

---

## [1.5.10] - 2026-12-08 (Tinh Gọn Thanh Tab Dự Án & Chế Độ Xem Trước Toàn Màn Hình)

### Cải tiến giao diện
- **Gỡ nút Dự án thừa trên thanh tab**: loại bỏ biểu tượng nút Dự án cạnh danh sách tab để thanh tiêu đề bài hát gọn gàng, liền mạch hơn.
- **Tự ẩn thanh tài khoản khi phóng to toàn màn hình**: khi bật chế độ xem trước toàn màn hình (Ctrl+Shift+F), tự động ẩn nút tài khoản góc phải để không che khung hình xem trước.

---

## [1.5.9] - 2026-12-08 (Sửa Triệt Để .KMX Trên Premiere Pro, Biến Đổi Vị Trí & Làm Mới Menu / Hộp Thoại)

### Sửa lỗi & Cải tiến
- **Sửa lỗi .KMX nền đen không hiện chữ & giật trên Premiere Pro**: đóng gói đủ runtime Skia cho Frame Server, tăng tốc zero-copy (~171 fps 1080p, ~45 fps 4K), phân giải thích ứng 1/2 & 1/4 và tự cập nhật plugin MediaCore.
- **Gom Xuất sang CapCut vào Chức năng xuất & dời Tỷ lệ điểm ảnh**: gộp đủ 3 chế độ (Xuất Video, Xuất sang CapCut, Xuất Âm thanh) vào hộp thoại xổ xuống và dời Tỷ lệ điểm ảnh sang khu vực Xuất Video.
- **Điều chỉnh Vị trí (X, Y) & kéo chuột trực tiếp trên màn hình**: thêm ô X/Y dưới mục Biến đổi, hỗ trợ kéo thả video trực tiếp kèm căn giữa nam châm, đồng bộ 1:1 giữa xem trước và xuất video.
- **Sắp xếp lại 6 thanh menu & thiết kế mới 3 hộp thoại**: tổ chức khoa học Tệp, Sửa, Mẫu, Công cụ, Giao diện, Trợ giúp; làm mới bảng Phím tắt (tìm kiếm + 2 cột), Giới thiệu Karamax và Tài khoản & Bản quyền.
- **Tinh gọn Công cụ & khóa Auto-Pilot backend**: gỡ bỏ Bản đồ Khổ Hát và Chấm Mốc Đầu Khổ trên cả giao diện lẫn backend; khóa cứng các API Auto-Pilot đang tạm ẩn.

---

## [1.5.8] - 2026-12-08 (Thanh Tỷ Lệ Biến Đổi Video, Gọn Tab Xuất Tệp & Cấu Hình Engine Mặc Định VN Pro)

### Tính năng & Cải tiến
- **Thanh Tỷ lệ biến đổi video (Biến đổi ▸ Tỷ lệ)**: thêm thanh trượt phóng to/thu nhỏ 10%–400% dưới Màn hình (Screen), đồng bộ 1:1 giữa xem trước trực tiếp và xuất video FFmpeg/Skia/WebCodecs.
- **Gọn tab Xuất tệp bằng hộp thoại xổ xuống**: gộp Xuất Video, Xuất sang CapCut PC và Xuất Âm thanh rời vào danh sách chọn chức năng ở đầu tab, loại bỏ cuộn dọc rườm rà.
- **Cấu hình Engine mặc định chuẩn VN Pro**: khi cài mới hoặc tạo dự án mới tự bật sẵn Stem Studio HD (GPU), Khử vang, FLAC Lossless, Voice VN Pro, Dò/Căn chỉnh CTC và Sync VN Pro (15ms).

---

## [1.5.7] - 2026-12-08 (Tách Biệt 100% Hiệu Ứng Giữa Các Mẫu & Tinh Gọn Menu Tệp)

### Sửa lỗi
- **Tách biệt hoàn toàn hiệu ứng giữa các mẫu**: khi chuyển từ mẫu tùy chỉnh sang mẫu có sẵn (Karamax Tím/Xanh Cổ Điển, Quét mượt KTV...) hoặc giữa các mẫu .kstpl, tự xóa sạch hiệu ứng nảy chữ, chuyển cảnh twist, mềm biên, viền 2/3, bố cục 1 dòng và bìa intro của mẫu cũ.
- **Tinh gọn Menu Tệp**: loại bỏ dòng trùng lặp Quản lý dự án (Thư viện) khỏi menu Tệp để thao tác gọn gàng hơn.

---

## [1.5.6] - 2026-12-08 (Cô Lập 100% Dự Án Kiểu CapCut, Khóa Rò Rỉ Mẫu & Sửa Toàn Diện Menu Tệp)

### Nâng cấp & Sửa lỗi
- **Cô lập hoàn toàn từng dự án nhạc kiểu CapCut**: tách riêng cấu hình xuất video, AI, ghi nhịp và deep-clone kiểu chữ theo từng bài; chọn Mẫu (.kstpl) không còn đè tên bài hát cũ hay ảnh hưởng sang tab khác.
- **Bổ sung hộp thoại Quản lý dự án (Ctrl+Shift+O)**: lưu tách từng dự án độc lập, hỗ trợ tìm kiếm, mở, đổi tên, nhân bản, xóa kèm dọn Beat/Vocal tạm và vá triệt để lỗi xóa nhầm Beat/Vocal của tab đang mở.
- **Sửa toàn diện Menu Tệp**: khôi phục nút Xuất phụ đề chuẩn (.ASS/.LRC/.SRT), sửa Lưu dự án (Ctrl+S), Nhập âm thanh, Xuất Video/CapCut hoạt động chuẩn ở mọi chế độ và chống tạo tab trùng khi mở dự án gần đây.

---

## [1.5.5] - 2026-12-08 (Chuẩn Hóa Thương Hiệu Karamax, Dọn Sạch Mã Cũ & Đồng Bộ Metadata Hệ Thống)

### Dọn dẹp & Chuẩn hóa
- **Gọn nhẹ & sạch hoàn toàn mã nguồn cũ**: gỡ bỏ toàn bộ thành phần tương thích định dạng phụ đề cũ không còn sử dụng và chuẩn hóa hộp thoại mở/lưu phụ đề về định dạng gốc .KMX / .ASS / .LRC / .SRT.
- **Đồng bộ bản quyền & thông tin ứng dụng trên Windows**: cập nhật đồng nhất phiên bản 1.5.5.0, bản quyền Copyright © 2026 Karamax, định danh ứng dụng app.karamax.vn và tên tệp xuất âm thanh mặc định Karamax_Audio.
- **Giữ nguyên tuyệt đối dữ liệu người dùng**: mọi dự án, cài đặt và model AI đã tải trên máy vẫn được bảo toàn nguyên vẹn khi cập nhật lên phiên bản mới.

---

## [1.5.4] - 2026-12-07 (Chuẩn Gửi Vocal 16kHz Lossless FLAC & Vá Toàn Diện Độ Chính Xác Mashup Remix)

### Cải tiến & Sửa lỗi
- **Nâng cấp đường truyền giọng hát lên chuẩn 16kHz Lossless FLAC không mất dữ liệu**: loại bỏ hoàn toàn méo tiếng MP3 64kbps trên giọng nữ cao nhạc remix/EDM (tự động giữ nguyên chất lượng như chạy WAV trực tiếp trên máy, tự fallback MP3 cho liên khúc dài >10 phút).
- **Chặn triệt để lỗi tự bịa tiếng Anh & rớt/nuốt câu trên Mashup Remix**: đồng bộ bộ tách lời chuẩn và bộ dò âm vị CTC ±20ms, chống ghi đè câu chuẩn khi câu sát nhịp và chống câu dài nuốt câu kế tiếp.

---

## [1.5.3] - 2026-12-07 (Khôi Phục Độ Mượt 60fps Khi Quét Chữ Karaoke)

### Sửa lỗi hiệu năng
- **Khắc phục triệt để giật khung hình khi chạy chữ karaoke**: tối ưu CSS thanh tiến trình & bộ lắng nghe trạng thái để phát xem trước 60fps mượt tuyệt đối như bản gốc, đồng thời giữ nguyên chuyển động mượt khi đang xử lý AI.

---

## [1.5.2] - 2026-12-07 (Tự Động Nhận Thư Mục Cài Đặt Cũ Khi Cập Nhật & Giao Diện Cài Đặt Tiếng Việt)

### Cải tiến & Sửa lỗi
- **Tự động nhận đúng thư mục Karamax đã cài trước đó**: trình cập nhật và bộ cài tự tìm thư mục cài cũ (kể cả ổ đĩa tùy chọn), bỏ qua bước chọn thư mục khi nâng cấp và tự cài đè an toàn.
- **Giao diện cài đặt tiếng Việt mặc định**: hiển thị rõ đường dẫn cập nhật tự động tìm thấy khi chạy thủ công, và tự cài im lặng + tự mở lại khi cập nhật 1 chạm từ trong ứng dụng.

---

## [1.5.1] - 2026-12-07 (Cập Nhật 1 Chạm Trong Ứng Dụng, Thanh Tiến Trình Chạy Mượt & Vá Độ Chính Xác Mashup)

### Cải tiến & Sửa lỗi
- **Cập nhật 1 chạm trong phần mềm**: tự hiện thông báo khi có bản mới — bấm OK là tự tải, xác thực Ed25519 + SHA-256, cài đè giữ nguyên dự án và tự mở lại Karamax.
- **Thanh tiến trình & phần trăm chạy mượt**: bỏ mốc đứng 28% khi đồng bộ Cloud, thêm hiệu ứng thanh chạy liên tục và nhịp thở chấm trạng thái cho tách nhạc, khớp phụ đề và xuất video.
- **Khớp lời mashup dài chuẩn xác hơn**: sửa triệt để lỗi mất chữ đầu "Ai" trên lời tự dán và lỗi rớt/lặp đoạn trên mashup nhiều bài.

---

## [1.5.0] - 2026-12-07 (GĐ 8: Kiến Trúc Đa-VPS CPU `[NT 30K]` INT8, Khiên Chống Spam 4 Lớp, BYOK Tự Kiểm/Nghe Lại, Gói Pro 99k Không Giới Hạn & Gia Cố Chống Crack)

### Thêm mới & Tối ưu
- **Động cơ `[NT 30K]` Thuần VPS CPU (`python_worker/ctc_onnx_adapter.py`, `Karamax_CloudServer/scripts/export_ctc_selective_int8.py`, `deploy/Dockerfile.vps-cpu`, `docker-compose.vps.yml`)**: xuất `NT_wav2vec2_vn_30k_ctc` sang `nt30k_ctc_int8_selective.onnx` (`340,5 MB`, bảo toàn FP32 trên 91 node nhạy cảm `feature_extractor` / `feature_projection` / `lm_head`, lệch trung bình `< 0,5ms` so với PyTorch GPU gốc, ép vùng 10s trong `~0,47s` trên 4 nhân CPU) kết hợp `NT_whisper_singing_30k_ct2` `INT8` (~1,2 GB RAM thường trực toàn VPS, loại bỏ 100% chi phí RunPod GPU tính theo giây).
- **Gói AI Đa Ngữ Công Khai Tùy Chọn Chạy Local (`python_worker/local_multilingual.py`, `server/local/localMultilingualRunner.mjs`, `runtimeProbe.mjs`)**: tách gói `multilingual_turbo` (`Faster-Whisper Large-v3-Turbo` MIT — 99 ngôn ngữ ngoại) chạy trực tiếp trên GPU/CPU máy khách (`0%` tải VPS) và chuẩn hóa dòng qua `/v1/align/postprocess` (`#3`).
- **Bộ Chia Tải Đa-VPS Song Song & Phân Làn 2 Tầng (`workerBridge.mjs`, `localServer.mjs`, `postprocessRunner.mjs`)**: hỗ trợ ghép `1..N` máy VPS CPU qua mạng LAN nội bộ / Tailscale (`WORKER_URLS`, định tuyến `Least-Busy` + tự động chuyển đổi dự phòng `Zero-Downtime Failover`), tách **Làn Nhanh Vùng Ngắn (`regionQueue`)** độc lập với **Làn Nguyên Bài (`alignQueue`)**, và chuyển `#3 postprocess` chạy trực tiếp trong tiến trình `control_api` (`0ms` HTTP, sửa lỗi `rawLines || lines` & tham số `alignMashupWithWhisper`).
- **Cắt Audio Vùng ~40 KB & BYOK Tự Kiểm / Nghe Lại (`server/local/cloudTransport.mjs`, `byokRegionHelper.mjs`, `cloudAlignClient.mjs`)**: cắt đúng khoảng `[startTime, endTime]` kèm bù `clipOffsetSec` trên `brainRunner.mjs` (giảm dữ liệu tải lên từ ~1,8 MB xuống ~40–80 KB), mở khóa BYOK ElevenLabs / Gemini cho `transcribe-region` kèm vòng lặp tự đo sóng giọng & nghe bù đoạn hụt (tối đa 2 vòng cứu hộ).
- **4 Lớp Khiên Giao Thông & Bảng Giá Mềm Pro 99k (`trafficShield.mjs`, `align.mjs`, `authMiddleware.mjs`, `accountPaywallModal.js`)**: tích hợp `In-Flight Lock`, `24h SHA-256 Result Cache` (bấm lại 1.000 lần trả ngay `< 50ms`, `0%` tải CPU), khóa vùng `<= 45s` / `650 KB`, trần chạy lại mỗi bài/ngày, khóa thu hồi thiết bị thực thời `X-Karamax-Device` và cập nhật gói **Karamax Pro 99.000đ/tháng (`249k/3 tháng` · `790k/năm`) — Không giới hạn số bài**.
- **Gia Cố Chống Crack Thương Mại (`licenseGuard.mjs`, `accountStore.mjs`, `release_integrity.mjs`, `build_release.mjs`, `verify_release.mjs`)**: loại bỏ hoàn toàn `DEV_BYPASS_PRO` & `DEV_NO_AUTH` ở cấp biên dịch, ghim cứng khóa công khai `ED25519_PUBLIC_KEY_PEM` và danh sách tên miền chính thức bên trong `licenseGuard.jsc`, bật Fuse `EnableCookieEncryption=true`, và ký chữ ký số Ed25519 cho `resources/integrity.json` bảo vệ toàn bộ tệp Python nằm ngoài `app.asar` (**8/8 PASS** trên `verify_release.mjs`).

---

## [1.4.0] - 2026-12-06 (GĐ 7: Cập Nhật Tự Động 3 Tầng Ed25519 + SHA-256, Cưỡng Chế `minClientVersion` & Pipeline Phát Hành)

### Thêm mới
- **CloudServer Signed Release Manifest & Cưỡng chế phiên bản tối thiểu (`Karamax_CloudServer/control_api/src/routes/updates.mjs`, `app.mjs`, `health.mjs`)**: bổ sung `GET /v1/updates/latest` trả `release_manifest` đã ký **Ed25519**, bổ sung `latestClientVersion` trên `/v1/meta`, và khóa HTTP **`426 CLIENT_UPGRADE_REQUIRED`** trên `/v1/align/*` + `/v1/license/*` khi header `X-Karamax-Version` thấp hơn `MIN_CLIENT_VERSION`.
- **Bộ cập nhật tự động xác thực kép Ed25519 + SHA-256 (`server/local/updateManifest.mjs`, `server/local/autoUpdater.mjs`, `server/local/routes/updateRoutes.mjs`)**: xác thực chữ ký Ed25519 trực tiếp qua `licenseGuard.jsc`, hỗ trợ tải bộ cài Windows NSIS bằng `HTTP Range` (Tạm dừng / Tiếp tục), bắt buộc xác thực SHA-256 sau khi tải và **tính lại SHA-256 ngay trước khi chạy** (chống tráo tệp TOCTOU trên đĩa), đồng thời gắn phiên bản động từ `package.json` vào `/api/system/health` và header `X-Karamax-Version`.
- **Giao diện Thông báo & Nâng cấp Tự động (`renderer_addons/autoUpdateAddon.js` + `autoUpdateAddon.css`)**: chuẩn dark-flat `--ks-*`, tách DOM hoàn toàn khi đóng giữ nguyên phím `Space`, kiểm tra bản mới âm thầm khi khởi động, tự bật hộp thoại nâng cấp bắt buộc khi `currentVersion < minClientVersion`, gắn nút **Bản mới v...** gọn trên thanh tiêu đề khi có bản cập nhật và nút **Cập nhật** thủ công trong hộp thoại Tài khoản / Đăng nhập.
- **Pipeline phát hành 1 chạm & Đóng gói Runtime R2 (`scripts/release_pipeline.mjs` `npm run release`, `scripts/pack_runtime_zips.mjs` `npm run pack:runtime`)**: tự động chạy trọn chuỗi `build:dev` → `build:release` → `verify:release` (7/7) → `build:installer` → hook ký số **Certum EV `signtool.exe`** (`--sign-ev`) → ký **`release_manifest.json` bằng Ed25519**, kèm công cụ nén gói `ffmpeg` + `python_runtime` CPU sạch cho Cloudflare R2.
- **Quy chuẩn & Sổ tay vận hành (`AI_EDITING_RULES.md`, `docs/RELEASE_AND_DEPLOY_RUNBOOK.md`)**: hoàn thiện bảng kỷ luật cập nhật 3 tầng, quy trình ký số Certum EV, upload Cloudflare R2, deploy RunPod Serverless và rollback khẩn cấp.
- **Bộ kiểm thử tự động GĐ 7 (`scripts/test_phase7_autoupdate_and_release.mjs`)**: đạt **5/5 PASS** (CloudServer `/v1/updates/latest` + HTTP `426`, chặn giả mạo 1 byte Ed25519/sai khóa, chặn sai SHA-256 bộ cài, tải `HTTP 206` Pause/Resume + chặn tráo tệp TOCTOU, kiểm định `release_pipeline.mjs` + `pack_runtime_zips.mjs`).

---

## [1.3.0] - 2026-12-06 (GĐ 6: Bộ Cài Windows NSIS Siêu Nhẹ 83.2 MB & First-Run Setup Wizard Tải Runtime)

### Thêm mới
- **Tách độc lập Local Python Worker (`python_worker/local_runtime_utils.py`)**: bóc tách 7 hàm tiện ích cục bộ (`SHARED_MODELS_ROOT`, `bootstrap_runtime_paths`, progress callbacks, `rescue_wet_erased_vocals`) khỏi `ctc_common.py` để `separate.py` chạy độc lập 100% trên máy khách sạch không chứa `ctc_common.py` (tổng đúng 4 file Python sạch trên bản phát hành; `benchmark_regression.py` bảo toàn **4/4 = 100.00% PASS**).
- **CloudServer Runtime Manifest API (`Karamax_CloudServer/control_api/src/routes/runtime.mjs`)**: bổ sung endpoint công khai `GET /v1/runtime/manifest` phân phối siêu dữ liệu phiên bản, kích thước, mã băm SHA-256 thực tế cho 2 gói tải (`default_cpu` ~480 MB gồm FFmpeg + Python 3.11 ONNX + 3 model UVR-MDX-NET và `rtx_roformer` ~3.5 GB bổ sung PyTorch CUDA + Mel-Band RoFormer 11.43 dB), hỗ trợ Cloudflare R2 CDN / Presigned URL.
- **Bộ tải Runtime có Tạm dừng / Tiếp tục (`server/local/runtimeProbe.mjs`, `server/local/runtimeBootstrap.mjs`, `server/local/routes/runtimeRoutes.mjs`)**: hỗ trợ dò phần cứng & kiểm tra `vcruntime140_1.dll`, tải `HTTP Range` (`206 Partial Content`) cho phép Tạm dừng / Tiếp tục giữ nguyên file `.part`, **bắt buộc xác thực SHA-256** (tự xóa bản hỏng nếu sai mã băm), giải nén ZIP an toàn (`tar` + fallback `Expand-Archive`), và làm mới `PATH` + `hw_profile_cache.json` nóng không cần khởi động lại Karamax.
- **First-Run Setup Wizard UI (`renderer_addons/setupWizardAddon.js` + `setupWizardAddon.css`)**: giao diện phẳng tối chuẩn `--ks-*`, tách khỏi DOM hoàn toàn khi đóng giữ nguyên phím `Space`; tự động mở duy nhất khi chạy trên máy sạch (`needsFirstRunSetup === true`) và có nút mở thủ công **"Gói tách nhạc Local"** trong hộp thoại Tài khoản / Đăng nhập.
- **Bộ cài đặt Windows NSIS LZMA Solid (`installer/karamax.nsi`, `scripts/build_installer.mjs`, `npm run build:installer`)**: tự trích xuất `installer/karamax.ico` (4 độ phân giải 16/32/48/256px) từ `Karamax.exe`, cài mặc định cho người dùng hiện tại (`%LOCALAPPDATA%\Programs\Karamax`, không cần UAC), kiểm tra `vcruntime140_1.dll` trên Windows 64-bit, tạo shortcut Desktop & Start Menu, đăng ký Add/Remove Programs kèm `Uninstall.exe` sạch **bảo toàn `%APPDATA%\KaraStudioAI_Data` và `%LOCALAPPDATA%\KaraStudioAI\models`**; xuất `Karamax_Setup_1.3.0.exe` siêu gọn **83.2 MB** cùng `installer_manifest.json` (SHA-256).
- **Tài liệu thử nghiệm Beta (`docs/BETA_TESTING_GUIDE.md`)**: hướng dẫn 1 trang cho Beta Tester về cấu hình CPU/RTX, đối chiếu SHA-256, VirusTotal, cách vượt cảnh báo Windows SmartScreen trước khi ký chứng chỉ EV và checklist Windows Sandbox.
- **Bộ kiểm thử tự động GĐ 6 (`scripts/test_phase6_installer_and_bootstrap.mjs`)**: đạt **5/5 PASS** (tách nhạc độc lập không cần `ctc_common.py`, tải HTTP 206 Pause/Resume + chặn sai SHA-256 + giải nén ZIP, dò máy sạch/máy nhà, kiểm định `Karamax_Setup_1.3.0.exe` & SHA-256, cài ngầm `/S` → khởi chạy thật `Karamax.exe` từ `app.asar` + `licenseGuard.jsc` `402 PRO_REQUIRED` → gỡ cài đặt sạch `/S`).

---

## [1.2.1] - 2026-12-06 (Menu Xổ Xuống Danh Sách Tab Dự Án Khi Tràn Màn Hình)

### Thêm mới
- Bổ sung `renderer_addons/projectTabsDropdownAddon.js` + `projectTabsDropdownAddon.css` (tuân thủ chuẩn màu phẳng `--ks-*` trên cả 3 theme, tách DOM hoàn toàn khi đóng giữ nguyên phím `Space`): tự động hiện nút xổ xuống kèm số lượng dự án (`12 ▾`) ở mép phải thanh tab ngay cạnh nút `+` khi danh sách dự án nhạc tràn màn hình, hỗ trợ tìm nhanh không phân biệt dấu tiếng Việt (khi mở `>= 6` dự án), điều hướng phím mũi tên/`Enter`/`Esc`, cuộn mượt tab được chọn vào vùng nhìn thấy và đóng từng dự án ngay trong danh sách.

---

## [1.2.0] - 2026-12-06 (GĐ 5: Đóng Gói Chống Dịch Ngược — `utilityProcess`, V8 Bytecode `.jsc`, `app.asar` & Electron Fuses)

### Thêm mới
- Chuyển hoàn toàn tiến trình Backend trong `electron/main.js` sang **`electron.utilityProcess.fork()`** thông qua `electron/utilityBootstrap.cjs` và `startBackendServerFromUtility()` trong `server/index.mjs`, loại bỏ 100% `ELECTRON_RUN_AS_NODE=1` và bổ sung IPC tắt sạch không để tiến trình treo.
- Bổ sung `shared/runtimePaths.mjs` (`resolveUnpackedRoot`, `resolveSafeCwd`) và cập nhật toàn bộ đường dẫn chạy công cụ ngoài (`python_worker/separate.py`, `ffmpeg`, `public/fonts`, `nle_bridge`, `@napi-rs/canvas`) để hoạt động trơn tru khi đóng gói `resources/app.asar` + `app.asar.unpacked`.
- Bổ sung biên dịch **`licenseGuard.mjs` (+ `entitlementPolicy.mjs`) sang mã byte nhị phân V8 (`out/server/licenseGuard.jsc`)** qua `scripts/compile_v8_bytecode.cjs` & `server/local/bytecodeLoader.mjs` (đồng bộ đúng ABI V8 của Electron `33.4.11`, không còn mã nguồn kiểm tra Ed25519 dạng văn bản trong bản phát hành).
- Bổ sung `scripts/build_release.mjs` (`npm run build:release`): dựng bản thương mại sạch tại `J:\AITUDONGHOA.VN\Karamax_Release_Staging` (`~272.8 MB`, `app.asar` `6.39 MB`), gỡ bỏ 100% `server/brain/`, `runtime/` (`[NT 30K]`), toàn bộ script AI đám mây, file `.cpp/.rc/.ps1/.obj/.lib/.exp/.bak`, 53 gói `locales/` thừa và các dev deps (`react`, `lucide-react`, `zustand`, `esbuild`, `@electron/*`, `resedit`); đóng gói `app.asar`, nhúng mã băm SHA-256 PE resource `INTEGRITY / ELECTRONASAR` qua `resedit` và khóa toàn bộ **Electron Fuses** (`RunAsNode=false`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `EnableEmbeddedAsarIntegrityValidation=true`, `OnlyLoadAppFromAsar=true`).
- Bổ sung bộ kiểm thử bảo mật & chống chỉnh sửa tự động `scripts/verify_release.mjs` (`npm run verify:release`) đạt **7/7 PASS** (quét 0 rò rỉ trên đĩa & trong ASAR, kiểm tra mã byte V8 `KMXB`, kiểm tra Fuses & PE hash, chặn `ELECTRON_RUN_AS_NODE=1`, khởi chạy thật `Karamax.exe` từ `app.asar` qua `utilityProcess` + `licenseGuard.jsc` khóa HTTP `402 PRO_REQUIRED`, sửa thử 1 byte `app.asar` bị tự hủy ngay lập tức, bỏ qua thư mục giả `resources/app/`).

---

## [1.1.2] - 2026-12-06 (Vá lỗi bộ lọc khoảng lặng đầu câu bỏ sót chữ đầu có thanh nặng / ngân dài)

### Sửa lỗi
- **`python_worker/ctc_common.py`** (`snap_and_regularize_line_syllables`): bổ sung hàm bảo vệ `_has_strong_pre_valley_singing()` cho cả 3 nhánh đẩy đầu câu vượt thung lũng năng lượng (vốn chỉ nhằm lọc đuôi vang reverb yếu từ câu trước). Ngăn chặn việc xóa nhầm chữ đầu hát thật rõ tiếng/độ tin cậy CTC cao khi chữ kế tiếp có thanh nặng hoặc khoảng ngắt hơi ngắn (`>= 140ms`) — khắc phục dứt điểm lỗi trễ `+1.11s` chữ `"Má"` trên dòng nhạc bolero/dân ca (như `Má Thương Con Hoài` từ `02:35.91` về chuẩn `02:34.80`).
- Đã đồng bộ 1:1 sang `Karamax_CloudServer/gpu_worker/vendor` và xác nhận `benchmark_regression.py` đạt **4/4 PASS (100.00%)**.

---

## [1.1.1] - 2026-12-06 (Vá lỗi Khớp lời Ballad chậm, Custom-Paste DTW/CTC Audit & `padStart`)

### Sửa lỗi
- **`python_worker/acoustic_repeat_match.py`**: phân biệt nốt ngân cuối câu tự nhiên ở nhạc ballad chậm (`last_dur <= 7.5s`) với câu bị kéo giãn lỗi trong `line_is_anomalous()`, bảo vệ điệp khúc đã khớp chính xác khỏi bị DTW ghi đè nhầm, và loại bỏ câu trùng mép đầu/cuối khi Whisper kéo sớm chữ đầu điệp khúc.
- **`server/brain/routes/aiLyricsRoute.mjs`**: làm mới `officialMatchedLines` sau bước Acoustic DTW cho cả chế độ `custom-paste` và nhánh fallback offline (trước đây chỉ cập nhật cho Mashup), chấm dứt lỗi đánh nhầm toàn bộ câu điệp khúc DTW là `_isWhisperFallback: true` dẫn tới CTC Audit xóa mất chữ/câu thật.
- **`python_worker/ctc_phrase_spotter.py`**: siết điều kiện gộp cặp dòng trong Pre-Pass 2A (`_try_snap_fallback_indices`) bắt buộc phủ qua trung điểm của cả hai dòng và đạt tối thiểu 70% số từ, đồng thời chặn cắt cụt dòng đầy đủ về vế con ngắn hơn khi dòng gốc đã khớp cao.
- **`server/brain/lyricsAligner.mjs` & `server/brain/alignerCommon.mjs`**: chặn `padStart`/`padEnd` vượt qua khoảng lấy hơi `> 0.35s` để cướp từ của câu khác đứng trước (giúp giữ nguyên các câu hát khác lời ở điệp khúc live thay vì làm mất câu và kéo sớm 2,5 giây), kèm bộ lọc đối xứng gỡ từ đầu câu nhảy xa bất thường.
- **`python_worker/ctc_common.py`**: nới giới hạn kéo ngân cho âm tiết mở/mũi giữ dài giữa câu trước khoảng nghỉ rộng (`>= 1.40s`) theo đúng năng lượng vocal thực tế.
- Đã đồng bộ 1:1 toàn bộ lõi sửa lỗi sang `Karamax_CloudServer/gpu_worker/vendor` và xác nhận `benchmark_regression.py` đạt **4/4 PASS (100.00%)**.

---

## [1.1.0] - 2026-12-06 (GĐ 4: Kết Nối CloudServer, Đăng Nhập Google/Web & Khóa Bản Quyền 5 Cửa Ed25519)

### Thêm mới
- Bổ sung `shared/entitlementPolicy.mjs`: đồng bộ 1:1 chính sách CapCut-style Freemium & 5 cổng xuất Pro giữa `Karamax_CloudServer`, Desktop Backend và giao diện Paywall.
- Bổ sung `server/local/accountStore.mjs` & `server/local/licenseGuard.mjs`: lưu phiên đăng nhập (`accessToken`, mốc giờ đơn điệu chống chỉnh lùi đồng hồ) mã hóa AES-256-GCM qua DPAPI vào `%APPDATA%\KaraStudioAI_Data\account.json`, xác thực chữ ký **Ed25519** (`LicenseToken` dùng offline 7 ngày gắn chặt `deviceHash` + `aiReceipt`) và cưỡng chế HTTP `402 PRO_REQUIRED` trên cả 5 cổng đầu ra (`POST /api/export/render`, `/api/export/stream/start`, `/api/projects/save-file`, `/api/subtitles/export`, `/api/nle/export-capcut`, Batch `isBatch=true`).
- Bổ sung `server/local/routes/accountRoutes.mjs`: cổng đồng bộ đăng nhập 1 chạm qua trình duyệt Web / Google OAuth (`desktop-start` / `desktop-poll`), đăng nhập/đăng ký Email, kích hoạt & làm mới gói Pro, gỡ thiết bị cũ, và proxy kho Mẫu VIP R2 (`#4`).
- Kích hoạt đầy đủ `server/local/cloudAlignClient.mjs`: tự nén vocal chuẩn MP3 mono 16kHz 64kbps qua FFmpeg gửi lên `Karamax_CloudServer` (`/v1/align/submit`, `/region`, `/section-map`), hỗ trợ BYOK Gemini/ElevenLabs (`#2`) kèm hậu xử lý `#3` (`/v1/align/postprocess`), và tự lưu chữ ký `aiReceipt`.
- Bổ sung hình mờ `KARAMAX FREE` tại `server/local/renderer.mjs` khi người dùng Miễn phí chọn xuất MP4 cơ bản (≤1080p, ≤30fps).
- Bổ sung `renderer_addons/accountPaywallAddon.js` + `accountPaywallUi.js` + `accountPaywallModal.js` + `accountPaywallAddon.css` (tuân thủ tuyệt đối `UI_UX_GUIDELINES.md`, tách DOM hoàn toàn khi đóng để giữ nguyên phím `Space`): nút tài khoản/gói trên thanh tiêu đề, hộp thoại Đăng nhập Google/Web/Email, quản lý thiết bị, và **Popup trả phí 5 cửa kiểu CapCut** liệt kê từng tính năng Pro đang dùng kèm nút **"Gỡ tính năng Pro & Xuất MP4 cơ bản (1080p · 30fps · có hình mờ)"**.
- Bổ sung bộ kiểm thử tích hợp tự động `scripts/test_phase4_integration.mjs` (6/6 PASS: Ed25519 tamper/device/clock-rollback, Web handoff, 5 cổng HTTP 402 + render MP4 có hình mờ thật, nén MP3 -> CloudServer -> `aiReceipt`, và mở khóa Pro offline 7 ngày).

---

## [1.0.1] - 2026-12-06 (GĐ 0–2: Chuẩn Hóa, Tách Module & Vá Bảo Mật Localhost)

### Thêm mới
- Khởi tạo kho Git chính thức với điểm hồi phục `v1.0-baseline` và sao lưu đóng băng ngoài thư mục app.
- Bổ sung bộ tài liệu quy chuẩn: `ARCHITECTURE.md`, `AI_EDITING_RULES.md`, `CHANGELOG.md`, `THIRD_PARTY_LICENSES.txt`.
- Bóc tách toàn bộ mã nguồn Backend từ `out/server/index.mjs` (20.391 dòng) về cấu trúc module sạch: `electron/`, `shared/`, `server/local/`, và `server/brain/`.
- Bổ sung `scripts/build-server.mjs` hỗ trợ 2 đích build: `--target=dev` (đầy đủ máy nhà) và `--target=client-commercial` (gỡ bỏ hoàn toàn `server/brain/`, dùng `cloudAlignClient.mjs`).
- Bổ sung `server/local/secretStore.mjs` mã hóa BYOK API key (`geminiApiKey`, `elevenLabsApiKey`) bằng AES-256-GCM kết hợp master key DPAPI (`electron.safeStorage`).
- Bổ sung nhánh forced-align tiếng Anh sạch bản quyền `facebook/wav2vec2-base-960h` (Apache 2.0) trong `python_worker/ctc_common.py`.
- Đóng gói cục bộ 6 họ font UI trong `out/renderer/assets/ui-fonts/` để khởi chạy hoàn toàn offline.
- Bổ sung `renderer_addons/studioControlsAddon.js`:
  - Chế độ nền xem trước (`Nền Video` / `Nền Ca-rô`) áp dụng riêng cho từng video/dự án thay vì áp dụng hàng loạt trên toàn bộ các tab, có lưu nhớ theo từng tab.
  - Chỉ số `Tone` (`0st`) hỗ trợ kích chuột trực tiếp để nhập giá trị ngay lập tức (`-12st` → `+12st`, hỗ trợ số lẻ như `+1.5` / `-0.5`, phím mũi tên lên/xuống, `Enter`/`Esc`, double-click chữ `Tone` để về `0st`) trong khi vẫn giữ nguyên thao tác kéo và lăn chuột.
- Bổ sung `renderer_addons/fileMenuAddon.js` + `fileMenuAddon.css`: tổ chức lại menu `Tệp` phân cấp gọn gàng với menu con thả ngang (`Nhập ▸`, `Xuất ▸`, `Dự án gần đây ▸`), bỏ toàn bộ chú thích đuôi tệp rườm rà (`(.ksproj)`, `(.KMX / .ASS / .LRC / .SRT)`), tự ghi nhớ danh sách dự án gần đây, và giữ nguyên mục `Cài Plugin Adobe (Premiere / AE)...`.
- Bổ sung `renderer_addons/shortcutsAddon.js`: thêm bộ phím tắt dựng nhanh chuẩn CapCut/Premiere (`L` tua đi nhanh 2x→3x, `K` dừng tua nhanh & về 1.0x, `J` tua lùi nhanh 2x→4x→8x, `Q` xóa bên trái đầu phát, `W` xóa bên phải đầu phát có `Ctrl+Z` hoàn tác, `Ctrl +` / `Ctrl -` phóng to / thu nhỏ Timeline; hỗ trợ ổn định cả khi bật bộ gõ UniKey) và cập nhật bảng `Trợ giúp -> Phím tắt`.
- Bổ sung `renderer_addons/razorToolAddon.js` + `razorToolAddon.css`: công cụ **Dao cắt chữ (`B`)** trên Timeline với con trỏ lưỡi dao đồng bộ màu gốc phần mềm (`--ks-accent-bright`), tự động bắt khe chữ khi rê chuột kèm đường cắt dọc, gạch chân mô phỏng và khung xem trước `"Vế trái │ Vế phải"`, ẩn tooltip kéo mép thừa khi đang cắt, bỏ thông báo nổi góc phải, kích chuột để tách ngay có `Ctrl+Z` hoàn tác (nhấn `B`, `V` hoặc `Esc` để thoát).
- Ban hành bộ quy chuẩn thiết kế chính thức `UI_UX_GUIDELINES.md` (hệ token `--ks-*` cho 3 theme `default`/`darkest`/`medium`, font `Inter`/`Be Vietnam Pro` & `JetBrains Mono`, cấm màu gradient/neon kiểu AI, quy chuẩn phím tắt & UX) và khóa bắt buộc trong `AI_EDITING_RULES.md`.
- Bổ sung `renderer_addons/smartCaseUtils.js` + `smartCaseAddon.js`: tự động đồng bộ viết hoa đầu dòng / viết thường giữa dòng hai chiều (chuẩn Unicode tiếng Việt) khi kéo 1 hoặc nhiều chữ lên/xuống giữa các câu, đổi chỗ trong câu, tách câu (`Ctrl+B` / Dao cắt `B`), gộp câu (`Ctrl+G`), xóa chữ đầu dòng, chia đều câu (`rebalance`), và tự chia dòng trong cửa sổ Soạn lời (`Ngắt đúng = N` / `Tự ngắt dòng ≤ N`), đồng thời bảo vệ tên riêng giữa câu, chữ viết tắt in hoa (`DJ`, `VIP`), `"I"`/`"I'm"` và câu in hoa toàn bộ.
- Tích hợp **`Qwen/Qwen3-ForcedAligner-0.6B` (Apache 2.0)** thành nhánh **`Karamax Sync Global`** (`python_worker/qwen3_forced_aligner.py` chạy trực tiếp trên `qwen3_asr_backend` không cần cài thêm package ngoài): hỗ trợ căn từng từ & từng ký tự CJK/Kana cho **11 ngôn ngữ quốc tế** (Anh, Trung, Quảng Đông, Nhật, Hàn, Pháp, Đức, Tây Ban Nha, Ý, Bồ Đào Nha, Nga) kèm tinh chỉnh mép RMS 10ms, tự động định tuyến trong chế độ `Karamax Sync Auto (VN + Quốc tế)` và chọn tay qua `Karamax Sync Global (11 ngôn ngữ quốc tế)` trong khi bảo toàn 100% `[NT 30K]` cho nhạc Việt (`4/4 benchmark_regression PASS 100%`).
- Bổ sung `renderer_addons/exportLockModalAddon.js` + `exportLockModalAddon.css`: hộp thoại khóa toàn màn hình khi **Xuất Video** theo phong cách Adobe Premiere Pro (đồng bộ tuyệt đối bảng màu `--ks-*` của `UI_UX_GUIDELINES.md`), tự động dừng ngay video/âm thanh đang phát khi bắt đầu xuất để dồn tài nguyên GPU/CPU cho mã hóa, chặn toàn bộ thao tác chuột/phím tắt trong lúc render, hiển thị tên tệp, thông số (`4K · 60fps · MP4`), tiến độ %, thời gian đã chạy, thời gian còn lại (ETA), nút `Hủy xuất` liên kết luồng hủy gốc, trạng thái hoàn tất kèm nút `Mở thư mục tệp` / `Đóng`, và ẩn 2 nút thừa `Mở CapCut` (thanh trạng thái trên) + `Mở thư mục` (thanh kết quả CapCut).
- Bổ sung `renderer_addons/introCardProAddon.js` + `introCardProAddon.css` & nâng cấp `out/renderer/assets/introCardEngine.js` (đồng bộ 1:1 tới Preview, WebCodecs, Skia GPU, CapCut & ASS):
  - Chế độ **Vị trí tùy chỉnh** thay cặp `Mốc bắt đầu + Thời lượng hiện` bằng **2 mốc lấy kim phát trực tiếp** (`Mốc bắt đầu` + `Mốc kết thúc`, kéo chỉnh/nhập số giây trực tiếp + 2 nút `Lấy kim phát`, hỗ trợ khoảng tùy chỉnh toàn bài hát tới `3600s`).
  - Bổ sung mục **Logo bìa (tròn)** ngay dưới `Nhãn / Logo` kèm ảnh xem trước dạng tròn, nút chọn ảnh thay chữ `KA` và nút xóa nhanh; mọi ảnh logo nhập vào (vuông, chữ nhật, PNG/JPG/WebP) được tự động **cắt tròn (`clip` + `cover`) và đóng viền ánh kim khớp màu mẫu bìa** trên cả xem trước lẫn video xuất.
- Vá triệt để hệ thống **Hiệu ứng chữ hát & Hòa trộn** đồng bộ 1:1 từ **Live Preview** (`renderer_addons/effectsBlendFixAddon.js`) tới **Canvas / WebCodecs / Skia GPU / FFmpeg Export** (`out/renderer/assets/karaokeCanvasEngine.js`, `out/server/skiaVideoRenderer.mjs`):
  - **Hòa trộn (`effects.blendMode` & `subtitle.blendMode`)**: gỡ bẫy CSS Stacking Context & triệt tiêu nền trắng trên Live Preview bằng cách áp `mix-blend-mode` trực tiếp trên lớp container lời (đồng cấp `<video>`), đồng thời bổ sung bộ lọc FFmpeg `blend=all_mode=<mode>` + `alphamerge` chuẩn alpha hỗ trợ đủ **12 chế độ hòa trộn** khi xuất MP4/MOV.
  - **Phạm vi dòng (`effects.showingScope`)**: kích hoạt thực sự 3 chế độ `Tất cả các hàng`, `Hàng đang hát` (ẩn hàng chờ), và `Theo vai hát` trên cả Preview lẫn Export.
  - **Lớp áp dụng = Chỉ viền chữ (`overlayScope: "stroke-only"`)**: giữ nguyên ruột chữ gốc thay vì ẩn/cắt mất thân chữ khi quét màu viền.
  - **Mềm biên chuyển màu & Tăng sáng (`gradientOverlayEnabled` / `gradientOverlayLightenPct`)**: sửa nút tắt mềm biên trên `Quét mượt KTV`, bổ sung `brightness(...)` vào Canvas/Skia Export và phản hồi ngay khi kéo thanh `Tăng sáng` lúc dừng phát.
  - **Chuyển cảnh ra / vào (`In` / `Out`)**: sửa lỗi `outDur = 0` khiến hiệu ứng `Lúc ẩn đi (Out)` không chạy khi câu nối sát nhau, bỏ cắt ngắn `inDur = 0.12s`, hỗ trợ `transitionOutAmount` / `transitionOutCurve`, và tự phát thử 1 nhịp (`In -> Hold -> Out`) ngay trên màn hình xem trước khi chỉnh thông số lúc đang dừng.

### Bảo mật & Ổn định
- Tự động gắn header `X-App-Token` qua Electron `session.defaultSession.webRequest` và tự chuyển cổng nếu cổng `3008` bị chiếm dụng (không sửa bundle UI đóng băng).
- Middleware Express trả `401 Unauthorized` cho mọi request tới `/api/*`, `/temp/*`, `/output/*` không có `X-App-Token` hợp lệ.
- Thu hẹp `cors()` về origin nội bộ và gỡ `"Access-Control-Allow-Origin": "*"` ở `streamLocalMedia`.
- Khóa danh sách trắng `ALLOWED_CONFIG_KEYS` cho `POST /api/config` (chặn tuyệt đối `pythonBinOverride` qua HTTP) và chuyển `saveConfig()` / `writeIntroPresetsSafe()` sang ghi nguyên tử.
- Khóa `deleteTemplateFile()` chỉ cho phép xóa file nằm trong `templatesDir` (trả `403` nếu vượt phạm vi).
- Bổ sung file log backend xoay vòng 5 MB tại `%APPDATA%\KaraStudioAI_Data\logs\backend.log`, giới hạn 3 lần restart/60s, chờ `/api/system/health` trước khi mở cửa sổ, sửa `cleanQuit()` chờ `/api/system/shutdown`, khóa `F12` ở bản production.
- Bổ sung `uncaughtException`, `unhandledRejection`, Express error middleware, giới hạn `jobProgressMap` ≤ 100 mục, dọn dẹp `uploads/` + `proxy_cache/`, và cờ `KARASTUDIO_COMMERCIAL_MODE=1` tắt cào HTML lyric bên thứ ba.

### Dọn dẹp & Loại bỏ Framework Phi Thương Mại
- Di chuyển `MODELS_NT_30K_BACKUP` (2,75 GB), `resources/app/backups` (10,3 MB) và 21 file `.bak*` ra khỏi cây chạy thật sang thư mục backup riêng.
- Xóa triệt để toàn bộ framework/model không được phép thương mại khỏi Karamax: `sherpa_aligner.py` (`CC-BY-NC-ND-4.0`), `Meta MMS_FA` (`CC-BY-NC-4.0`), `nguyenvulebinh/lyric-alignment` + `vi_spoken_norm.py` + `lyric_align_read_map.json` (`CC-BY-NC-4.0`), và `dereverb_mel_band_roformer_anvuew` (`GPL-3.0`, thay bằng nhánh MIT `UVR-MDX Reverb_HQ_By_FoxJoy` + DSP).
- Sửa lỗi quy đổi đường dẫn tương đối trong `get_custom_trained_models_cfg()` để `[NT 30K]` luôn tự nạp đúng 100% bất kể thư mục làm việc hiện tại.

---

## [1.0.0] - 2026-12-06 (`v1.0-baseline`)

### Nền tảng ban đầu
- Tích hợp bộ model tự huấn luyện **`[NT 30K]`**: `NT_whisper_singing_30k_ct2` (CTranslate2 float16) và `NT_wav2vec2_vn_30k_ctc` (XLS-R 300M CTC 96 token dấu thanh).
- Tích hợp Joint Scoring + 2-Pass Viterbi (`joint_scorer.py` + `joint_weights.json`, khóa Rubato `rho <= 0.35`), tách nhạc Mel-Band RoFormer, xuất `.ASS`/`.KMX`, Skia/NVENC/FFmpeg/WebCodecs 4K, và plugin Adobe Premiere (`KaramaxImporter.prm`).
