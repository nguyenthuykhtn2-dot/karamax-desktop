# Hướng dẫn Cài đặt & Thử nghiệm Karamax Beta (Windows 64-bit)

Tài liệu rút gọn 1 trang dành cho cộng tác viên Beta Test bản thương mại **Karamax v1.3.0**.

---

## 1. Yêu cầu cấu hình máy tính

| Hạng mục | Cấu hình Tối thiểu (Gói CPU) | Cấu hình Khuyên dùng (Gói GPU RTX) |
| :--- | :--- | :--- |
| **Hệ điều hành** | Windows 10 / 11 64-bit (x64) | Windows 10 / 11 64-bit (x64) |
| **CPU / RAM** | 4 nhân trở lên · 8 GB RAM | 8 nhân trở lên · 16 GB RAM |
| **Card đồ họa** | GPU tích hợp (Intel/AMD) hoặc bất kỳ | **NVIDIA RTX >= 6 GB VRAM** (tách vocal SOTA & xuất NVENC) |
| **Ổ cứng trống** | ~1.5 GB (App + gói tách nhạc CPU) | ~5.0 GB (App + PyTorch CUDA + Mel-Band RoFormer) |
| **Thư viện hệ thống** | Microsoft Visual C++ 2015–2022 (x64) | Microsoft Visual C++ 2015–2022 (x64) + Driver NVIDIA mới |

---

## 2. Kiểm tra an toàn & Bỏ qua cảnh báo Windows SmartScreen (Bản Beta chưa ký EV)

> **Lưu ý:** Trong giai đoạn Beta nội bộ (trước khi ký chứng chỉ số **Certum EV Code Signing** ở bản phát hành rộng rãi), Windows Defender SmartScreen có thể hiển thị hộp thoại *"Windows protected your PC"*. Đây là cảnh báo mặc định với mọi file `.exe` mới phát hành chưa có chứng chỉ EV.

1. **Kiểm tra toàn vẹn SHA-256** trước khi cài (đối chiếu với file `installer_manifest.json` gửi kèm):
   ```powershell
   Get-FileHash .\Karamax_Setup_1.3.0.exe -Algorithm SHA256
   ```
2. (Tùy chọn) Bạn có thể kiểm tra hash hoặc tải file lên [VirusTotal](https://www.virustotal.com) để xác nhận sạch mã độc trước khi chạy.
3. Khi chạy `Karamax_Setup_1.3.0.exe`, nếu hiện màn hình xanh SmartScreen:
   - Bấm dòng **`More info` (Thông tin thêm)** -> bấm nút **`Run anyway` (Vẫn chạy)**.
4. Bộ cài cài mặc định vào `%LOCALAPPDATA%\Programs\Karamax` (không cần quyền Admin UAC). Nếu máy thiếu `vcruntime140_1.dll`, bộ cài sẽ gợi ý tải trực tiếp từ Microsoft (`vc_redist.x64.exe`).

---

## 3. Lần mở đầu tiên (First-Run Setup Wizard)

- Khi mở **Karamax** lần đầu trên máy sạch, hộp thoại **Cài đặt Gói Tách Nhạc Local** tự động xuất hiện:
  - **Gói Mặc định CPU / DirectML (~480 MB):** Chạy tốt trên mọi máy tính (FFmpeg + Python 3.11 ONNX + 3 model UVR-MDX-NET).
  - **Gói Nâng cao GPU NVIDIA RTX (~3.5 GB):** Dành cho máy có RTX >= 6 GB VRAM (bổ sung PyTorch CUDA + Mel-Band RoFormer 11.43 dB).
- Quá trình tải hỗ trợ **Tạm dừng / Tiếp tục** (`HTTP Range`) và **tự động kiểm tra mã SHA-256** trước khi giải nén.
- Dữ liệu dự án được lưu tại `%APPDATA%\KaraStudioAI_Data` và model tại `%LOCALAPPDATA%\KaraStudioAI\models` — **không bị xóa** khi gỡ cài đặt hoặc nâng cấp phiên bản mới.

---

## 4. Danh sách kiểm tra trên máy sạch / Windows Sandbox

- [ ] Chạy `Karamax_Setup_1.3.0.exe` cài thành công, xuất hiện shortcut Desktop & Start Menu.
- [ ] Mở Karamax lần đầu: First-Run Setup Wizard tự bật, nhận đúng CPU/GPU, tải xong & báo `SẴN SÀNG`.
- [ ] Đăng nhập Google / Web hoặc Email tại nút **Đăng nhập** góc trên bên phải.
- [ ] Tách nhạc 1 bài hát Local -> tạo đủ `instrumental`, `vocals`, `vocals_dry`.
- [ ] Chạy **Tự động khớp lời (Cloud AI)** -> khớp chữ mượt, nghe thử bằng phím `Space` bình thường.
- [ ] Kiểm tra 5 cửa Free/Pro (xuất MP4 1080p có hình mờ miễn phí; 4K/60fps/CapCut/Adobe/Lưu `.ksproj` mở popup nâng cấp Pro).
- [ ] Gỡ cài đặt từ **Add or Remove Programs** -> thư mục cài đặt sạch, dữ liệu dự án trong `%APPDATA%\KaraStudioAI_Data` vẫn còn nguyên.
