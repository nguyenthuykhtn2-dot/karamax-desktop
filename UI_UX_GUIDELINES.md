# Quy Chuẩn Thiết Kế Giao Diện & Trải Nghiệm — Karamax (`UI_UX_GUIDELINES.md`)

> **BẮT BUỘC**: Mọi lập trình viên và trợ lý AI khi tạo mới hoặc chỉnh sửa giao diện, addon (`renderer_addons/`), menu, hộp thoại, hay công cụ tương tác trên **Karamax** phải tuân thủ tuyệt đối bộ quy chuẩn này.

---

## 1. Triết Lý Thiết Kế (Workstation Flat Dark)

**Karamax** là trạm biên tập video & phụ đề Karaoke chuyên nghiệp theo ngôn ngữ thiết kế **Adobe Premiere Pro / DaVinci Resolve**:
- **Tối giản — Phẳng — Chính xác — Tập trung vào nội dung Video & Timeline.**
- **CẤM TUYỆT ĐỐI phong cách "màu AI" lòe loẹt:**
  - ❌ **KHÔNG** dùng gradient nhiều màu (hồng–vàng–xanh, tím–xanh neon, cầu vồng) trên thanh công cụ, đường dẫn hướng, nút bấm hay thẻ thông báo.
  - ❌ **KHÔNG** dùng hiệu ứng phát sáng neon (`box-shadow: 0 0 8px <màu rực>`), `backdrop-filter: blur(...)` kiểu glassmorphism lòe loẹt, hoặc màu nền tối ám tím/xanh navy tự bịa.
  - ❌ **KHÔNG** dùng bo góc tròn lớn (`border-radius >= 8px`, pill `9999px` cho thẻ thông báo/nút chữ nhật).
  - ❌ **KHÔNG** tạo thẻ thông báo nổi lơ lửng góc màn hình (floating corner badge/toast) cho trạng thái công cụ khi thanh trạng thái dưới cùng (`statusBanner`) hoặc chính con trỏ chuột đã thể hiện rõ trạng thái.

---

## 2. Hệ Thống Token Màu Sắc Chính Thức (`--ks-*`)

Luôn dùng **CSS Custom Properties (`var(--ks-...)`)** để tự động đồng bộ hoàn hảo với cả 3 giao diện có sẵn của Karamax (`default`, `darkest`, `medium`) định nghĩa tại `out/renderer/assets/index-Ukcs7S0q.css`. **Không hardcode mã màu ngoài bảng dưới đây.**

### 2.1. Bề mặt trung tính (Pure Neutral Charcoal)
| Token CSS | Mặc định (`default`) | Siêu tối (`darkest`) | Trung bình (`medium`) | Mục đích sử dụng |
| :--- | :---: | :---: | :---: | :--- |
| `--ks-gutter` | `#111111` | `#090909` | `#171717` | Rãnh chia giữa các khung panel |
| `--ks-bg-stage` | `#121212` | `#0D0D0D` | `#191919` | Nền khung xem trước Video |
| `--ks-bg-well` | `#161616` | `#111111` | `#1F1F1F` | Ô nhập liệu, rãnh Timeline, vùng lõm |
| `--ks-bg-panel` | `#1F1F1F` | `#181818` | `#292929` | Nền panel chính & modal |
| `--ks-bg-panel-alt` | `#232323` | `#1C1C1C` | `#2E2E2E` | Thanh menu, dropdown, popover, footer |
| `--ks-bg-header` | `#272727` | `#212121` | `#333333` | Tiêu đề panel, thanh header modal |
| `--ks-bg-control` | `#313131` | `#2A2A2A` | `#3D3D3D` | Nút mặc định |
| `--ks-bg-control-hover` | `#3C3C3C` | `#343434` | `#484848` | Nút khi rê chuột (`:hover`) |
| `--ks-bg-control-active` | `#464646` | `#3E3E3E` | `#525252` | Nút khi nhấn giữ (`:active`) |
| `--ks-bg-selected` | `#1E4976` | `#19406B` | `#235386` | Dòng / mục đang chọn |

### 2.2. Đường viền (Crisp 1px Borders)
| Token CSS | Mặc định | Mục đích |
| :--- | :---: | :--- |
| `--ks-border-subtle` | `#2B2B2B` | Đường kẻ mảnh ngăn hàng bảng / thuộc tính |
| `--ks-border` | `#353535` | Viền panel, đường phân cách menu (`1px`) |
| `--ks-border-control` | `#454545` | Viền nút, input, select, dropdown, tooltip nổi |

### 2.3. Hệ thống chữ (Typography Hierarchy)
| Token CSS | Giá trị | Mục đích |
| :--- | :---: | :--- |
| `--ks-text-primary` | `#E6E6E6` | Chữ chính, tên nút, mục menu, nội dung đang hoạt động |
| `--ks-text-secondary` | `#A6A6A6` | Nhãn phụ, phím tắt, tiêu đề cột, vế chưa nhấn mạnh |
| `--ks-text-muted` | `#6E6E6E` | Placeholder, trạng thái trống, thông tin vô hiệu |

### 2.4. Màu nhấn & Ngữ nghĩa (1 Màu Nhấn Duy Nhất)
| Token CSS | Giá trị | Quy tắc sử dụng |
| :--- | :---: | :--- |
| `--ks-accent` | `#2680EB` | **Màu nhấn chính duy nhất** (nút hành động chính, mục menu hover, tab đang bật) |
| `--ks-accent-hover` | `#378EF0` | Hover cho nút chính |
| `--ks-accent-bright` | `#4B9CF5` | Đường dẫn hướng (playhead, dao cắt, viền focus, gạch chân mô phỏng, số scrubber) |
| `--ks-accent-soft` | `rgba(38, 128, 235, 0.16)` | Tô vùng chọn / vùng tách nhẹ trên Timeline |
| `--ks-accent-border` | `rgba(75, 156, 245, 0.55)` | Viền vùng chọn hoặc đường phụ dạng nét đứt |
| `--ks-status-ok` | `#2D9D78` | Trạng thái thành công / sẵn sàng (chấm nhỏ, không tô mảng lớn) |
| `--ks-status-warn` | `#D48817` | Cảnh báo nhẹ |
| `--ks-status-err` | `#D7373F` | Xóa / hủy / nút Ghi nhịp (`Record`) — chỉ dùng cho thao tác phá hủy hoặc ghi âm |
| `--ks-wave-beat` / `--ks-wave-vocal` | `#3B4D5E` / `#38B2A6` | Dành riêng cho sóng âm (Waveform) trên Timeline |

---

## 3. Quy Chuẩn Font Chữ & Cỡ Chữ

Toàn bộ font giao diện đã được đóng gói **100% offline** trong `out/renderer/assets/ui-fonts/` — **tuyệt đối không tải font từ Google Fonts hay CDN ngoài**.

- **Font giao diện chính (UI Sans):**
  ```css
  font-family: "Inter", "Be Vietnam Pro", "Segoe UI", system-ui, -apple-system, sans-serif;
  font-feature-settings: "cv02", "cv03", "cv04", "cv11";
  ```
- **Font số liệu, Timecode, Phím tắt & Thông số (Mono):**
  ```css
  font-family: "JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, SFMono-Regular, monospace;
  font-variant-numeric: tabular-nums;
  ```
- **Thang cỡ chữ trạm biên tập (High-Density Workstation Scale):**
  - `10px` – `10.5px`: Chỉ số phụ, timecode thước đo, nút nhỏ (`ks-btn-sm`), phím tắt trong menu (`Ctrl+S`), scrubber (`Tone`, `Beat`).
  - `11px`: **Chuẩn mặc định** cho nút bấm (`ks-btn`), ô nhập (`ks-input`), menu thả xuống (`ks-menu`), tooltip/preview, bảng thuộc tính.
  - `11.5px` – `12px`: Nút hành động lớn (`ks-btn-lg`), tiêu đề modal (`ks-modal-head`).
  - Không dùng cỡ chữ `>= 14px` trong thanh công cụ hoặc panel điều khiển để tránh vỡ mật độ không gian làm việc.

---

## 4. Hình Học, Kích Thước & Đổ Bóng

- **Bo góc sắc gọn (`border-radius`):**
  - `2px`: Tab nhỏ, thẻ thanh công cụ, khối câu phụ đề trên Timeline.
  - `3px`: Nút bấm, ô nhập, menu, menu con, tooltip xem trước.
  - `5px`: Hộp thoại Modal (`ks-modal`).
  - `9999px`: **Chỉ** dùng cho chấm trạng thái nhỏ (`ks-dot`, `6px–7px`) và nút tròn Play/Record trên thanh phát.
- **Chiều cao thành phần chuẩn:**
  - Thanh nhỏ (`ks-btn-sm`, `ks-scrubber`): `21px–22px`.
  - Chuẩn (`ks-btn`, `ks-input`, `ks-select`): `24px`.
  - Lớn (`ks-btn-lg`): `28px`.
- **Đổ bóng (Elevation):**
  - Chỉ áp dụng bóng tối trung tính cho lớp nổi (menu, tooltip, modal): `0 8px 20px rgba(0, 0, 0, 0.65)` hoặc `0 12px 30px rgba(0, 0, 0, 0.72)`.
  - Tuyệt đối không dùng bóng có màu (colored glow).

---

## 5. Quy Chuẩn Trải Nghiệm Người Dùng (UX) & Tương Tác

1. **Nhãn gọn gàng, không nhồi nhét kỹ thuật:**
   - Menu và nút bấm dùng tiếng Việt ngắn gọn, trực diện (ví dụ: `Mở dự án...`, `Tệp phụ đề...` thay vì liệt kê dài `(.KMX / .ASS / .LRC / .SRT)` ngay trên nhãn menu; chi tiết định dạng đưa vào `title` tooltip hoặc hộp thoại chọn tệp).
   - Không hiển thị tên nội bộ / model kỹ thuật thô (`Whisper`, `Wav2Vec2`, `MMS_FA`, `[NT]`) trên nhãn UI người dùng cuối — dùng bộ tên sản phẩm **Karamax** thống nhất.
2. **Phản hồi trạng thái tinh gọn, không gây nhiễu thị giác:**
   - Trạng thái ngắn hạn và hướng dẫn thao tác đẩy vào thanh `statusBanner` phía dưới cùng của cửa sổ.
   - Không treo thêm badge / thông báo nổi đè lên vùng Timeline hay góc dưới phải.
   - Khi đang ở chế độ công cụ đặc biệt (ví dụ Dao cắt `B`), tạm tắt `pointer-events` của các tay kéo phụ không liên quan để tránh bật tooltip chồng chéo.
3. **Phím tắt chuyên nghiệp & tương thích bộ gõ tiếng Việt (UniKey/EVKey):**
   - Luôn bắt phím chữ theo mã vật lý **`e.code`** (`KeyB`, `KeyQ`, `KeyW`, `KeyJ`, `KeyK`, `KeyL`…) để không bị lỗi khi người dùng bật gõ tiếng Việt Telex (`W` → `ư`).
   - Luôn khóa phím tắt đơn khi con trỏ đang trong `INPUT`, `TEXTAREA`, `SELECT`, `contentEditable`, khi mở modal/menu, hoặc khi đang ở chế độ Ghi nhịp (`recordSession.active`).
   - Mọi thao tác chỉnh sửa lời/nhịp từ phím tắt hoặc công cụ Timeline **bắt buộc** ghi lịch sử hoàn tác (`Ctrl+Z` / `Ctrl+Y`).
4. **Chỉnh sửa trực tiếp không giật bố cục (Zero Layout Shift):**
   - Khi mở ô nhập inline (như chỉnh chỉ số `Tone`), đặt lớp nhập vừa khít ngay trên vùng số liệu, bôi đen sẵn để gõ ngay, nhận `Enter`/`Blur` để lưu và `Esc` để hủy.
5. **An toàn React DOM cho `renderer_addons/`:**
   - Không sửa tay bundle đóng băng `out/renderer/assets/index-BMfrwukX.js`.
   - Không xóa/di chuyển nút DOM do React quản lý; lớp phủ overlay/editor luôn gắn ngoài `#root` (trên `document.body`) hoặc ẩn bằng CSS mà vẫn giữ nguyên cây phần tử React.

---

## 6. Danh Sách Tự Kiểm (Checklist) Trước Khi Hoàn Tất Mọi Thay Đổi UI

- [ ] Toàn bộ màu sắc dùng biến `var(--ks-...)`, tương thích cả 3 theme (`default`, `darkest`, `medium`).
- [ ] Không có gradient nhiều màu, không có glow neon, không có thẻ nổi thừa góc màn hình.
- [ ] Font chữ khớp `Inter / Be Vietnam Pro` (UI) và `JetBrains Mono` + `tabular-nums` (số liệu/phím tắt).
- [ ] Bo góc `2px–3px` (hoặc `5px` cho modal), cỡ chữ nằm trong thang `10px–12px`.
- [ ] Phím tắt dùng `e.code`, chạy tốt với UniKey, không đè ô nhập liệu và có `Ctrl+Z` hoàn tác.
- [ ] Nhãn ngắn gọn một dòng, không xuống dòng vỡ menu, không chứa đuôi tệp thừa hay mã kỹ thuật nội bộ.
