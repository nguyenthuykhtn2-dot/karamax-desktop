# KaraStudio AI — Gói Nâng Cấp Joint Scoring + Viterbi 2 Vòng (`KARAOKE MARK`)

## 1. Danh sách tệp trong gói thả vào dự án `KARAOKE MARK`

| Đường dẫn trong ZIP | Chức năng |
|---|---|
| `python_worker/joint_scorer.py` | **(Mới)** Bộ trích 84 đặc trưng thống nhất (nhóm A–F) + Bộ giải mã **Viterbi 2 vòng** (Vòng 1 không beat → kiểm tra khóa pha Rayleigh $\rho$ → Vòng 2 bám nhịp **chỉ khi** $\rho > 0.35$) + CLI `--extract-npz --beat-grid-out` nén đặc trưng bền vững. |
| `python_worker/train_joint_scorer.py` | **(Mới)** Bộ huấn luyện `joint_weights.json` (< 6 KB) theo **Listwise Softmax + L2 (L-BFGS-B)** 100% CPU: lấy mẫu phân tầng GOLD đồng thuận cao (`cer_consensus <= 0.10`, `prob >= 0.88`), **Dedup + GroupKFold theo `songTitle` / `work_key` / `session_id`**, **Audio-Label Sanity Validator**, tách báo cáo 2 nhóm nhịp ($\rho > 0.35$ vs $\rho \le 0.35$), và chấm điểm trực tiếp tập Hold-out thật (`--holdout-manifest`). |
| `python_worker/joint_weights.json` | **(Mới — ~5.1 KB)** Bộ trọng số huấn luyện phân tầng trên **226 bài GOLD đồng thuận cao** (321 đoạn vocal FLAC + lưới nhịp Ellis thật, 7.082 âm tiết, đủ 7 dòng nhạc Việt, **loại trừ tuyệt đối 6 bài Hold-out**). |
| `python_worker/ctc_common.py` | **(Cập nhật)** Cờ `enable_acoustic_onset_rules` + khóa fallback thương mại (chặn tự động rớt về `MMS_FA` CC BY-NC 4.0 khi không bật `KARASTUDIO_ALLOW_NONCOMMERCIAL=1`). |
| `python_worker/ctc_forced_align.py` | **(Cập nhật)** Tích hợp `--scorer-mode {auto,joint,rules,off}`, `--joint-weights-json`, `--teacher-priors-json`; hỗ trợ `KARASTUDIO_JOINT_SCORER=0` để quay về `rules` cũ tức thì. |
| `python_worker/ai_daemon.py` | **(Cập nhật)** Chuyển tiếp `scorer_mode` / `joint_weights_json`, thêm RPC CPU `extract_learning_features`, và khóa `sherpa_align` (CC BY-NC-ND 4.0) sau biến `KARASTUDIO_ALLOW_NONCOMMERCIAL=1`. |
| `python_worker/benchmark_regression.py` | **(Cập nhật)** Thêm `compute_onset_timing_metrics` (MAE, p50, p90, `% <= 30ms`, `% <= 50ms`, `% > 80ms`, `% > 100ms`, 4 nhóm âm đầu Việt `fric/stop/son/vow`) + chế độ **Ablation 4 chiều**. |
| `server/aiSelfLearning.mjs` | **(Cập nhật)** Tự động lưu bền vững `<stem>_feats.npz` + `<stem>_beat_grid.json` vào `gold_dataset/` & `teacher_dataset/` (chạy nền CPU không chặn luồng chính, loại trừ `*_beat_grid.json` khỏi bộ đếm mẫu). |
| `reports/ablation_cv_report.json` | Báo cáo đầy đủ 5-Fold GroupKFold OOF (226 bài GOLD) + Đánh giá độc lập trên **6 session thật của `KARAOKE MARK`** (`karastudio_real_acoustic_features.zip`). |

---

## 2. Kết quả Thực Tế Trên Tập Hold-Out Độc Lập Của `KARAOKE MARK` (0% Rò Rỉ)

Đánh giá hoàn toàn Zero-Shot (6 bài trong `karastudio_real_acoustic_features.zip` bị cấm tuyệt đối khỏi tập train 226 bài):

### A. Tổng hợp 4 chế độ trên 4 bài có nhãn đối chiếu ElevenLabs độc lập (1.765 âm tiết thật)
| Chế độ | MAE (ms) | Median p50 (ms) | Tail p90 (ms) | `<= 30 ms` | `<= 50 ms` | `> 80 ms` | `> 100 ms` |
|---|---:|---:|---:|---:|---:|---:|---:|
| **1. CTC only** | 39.06 | 19.00 | 91.00 | 66.40% | 82.32% | 11.39% | 9.18% |
| **2. CTC + Rule-based cũ** | 42.02 | 21.00 | 100.00 | 61.59% | 78.02% | 12.58% | 10.03% |
| **3. Joint Viterbi (Vòng 1 — không beat)** | **37.73** | **19.00** | **85.80** | **67.82%** | **83.40%** | **10.37%** | **8.56%** |
| **4. Joint Viterbi (Vòng 2 — có beat $\rho > 0.35$)** | **37.73** | **19.00** | **85.80** | **67.82%** | **83.40%** | **10.37%** | **8.56%** |

### B. Chi tiết từng bài Hold-Out (Joint Viterbi thắng 4/4 bài so với cả CTC only lẫn Rule-based cũ)
| Bài hát Hold-Out (`KARAOKE MARK` thật) | Số từ | `CTC only` | `Rule-based cũ` | **`Joint Viterbi`** | `<= 50ms` (`Rules` → `Joint`) |
|---|---:|---:|---:|---:|---:|
| **Tất Cả Là Hồng Ân** *(Thánh ca chậm)* | 381 | 60.9 ms | 65.1 ms | **59.5 ms** | `61.4%` → **`66.9%`** |
| **Pháo — Phố Không Buồn** *(Rap nhanh)* | 617 | 33.6 ms | 36.1 ms | **31.8 ms** | `83.0%` → **`89.0%`** |
| **Về Đâu Mái Tóc Người Thương** *(Bolero chậm)* | 200 | 27.4 ms | 28.1 ms | **24.3 ms** | `85.5%` → **`89.0%`** |
| **Mashup Rock Thiệp Hồng** *(Rock / Mashup)* | 567 | 34.4 ms | 37.8 ms | **34.3 ms** | `81.1%` → **`86.4%`** |

*(Cả 6/6 session bao gồm **Gọi Đò** và **Viết Tiếp Câu Chuyện Hòa Bình — Tùng Dương Concert** đều đạt `vocalOverlap = 1.00`, và vì là nhạc chậm/rubato hoặc mashup đổi tempo nên $\rho \le 0.35 \Rightarrow$ Vòng 2 tự tắt 100%, `maxBeatDeltaMs = 0.0 ms`).*

---

## 3. Kết quả 5-Fold GroupKFold (226 bài GOLD phân tầng, 7.082 âm tiết, tách 2 nhóm nhịp)

| Chế độ | MAE (ms) | p50 (ms) | p90 (ms) | `<= 30 ms` | `<= 50 ms` | `> 100 ms` |
|---|---:|---:|---:|---:|---:|---:|
| **1. CTC only** | 28.88 | 17.80 | 66.30 | 72.08% | 85.87% | 5.66% |
| **2. CTC + Rule-based cũ** | 32.15 | 20.20 | 71.74 | 65.25% | 81.84% | 5.87% |
| **3. Joint Viterbi (Vòng 1)** | **23.62** | **15.80** | **48.00** | **77.84%** | **90.74%** | **3.19%** |
| **4. Joint Viterbi (Vòng 2)** | **23.27** | **15.40** | **46.82** | **78.35%** | **91.06%** | **3.09%** |

- **Nhóm có nhịp rõ ($\rho > 0.35$, `n = 4.410`):** `Rules = 31.53 ms` → `Vòng 1 = 23.02 ms` → **`Vòng 2 = 22.47 ms`** (`92.1% <= 50ms`).
- **Nhóm Rubato / Chậm ($\rho \le 0.35$, `n = 2.672`):** `Rules = 33.18 ms` → `Vòng 1 = 24.62 ms` → **`Vòng 2 = 24.59 ms`** (`89.4% <= 50ms`, `0` vi phạm rubato).

### Kiểm chứng Vật lý Ngữ âm Tiếng Việt trên Trọng số Học được (`topFeatures`)
- `d_conf_x_abs_dt = -2.4661`, `d_abs_dt = -0.8218`: Neo chặt theo độ tự tin CTC (`conf >= 0.75` giữ sát mốc CTC, `conf` thấp tự nới cho âm học & lưới nhịp cứu).
- `c_cls2_x_c_min = +1.1312` đối xứng `c_cls0_x_c_min = -1.1227`: Âm vang (*m, n, nh, ng, l, r, v*) đòi hỏi **hữu thanh** (YIN periodicity cao), ngược lại âm xát (*s, x, ph, kh, th, h, tr, ch*) là **vô thanh**.
- `a_h_at = +1.1267`, `c_cls0_x_h_pre = +0.8803`: Bắt chính xác dải năng lượng xát cao tần `>= 3kHz` (giúp nhóm `fric` trên tập Hold-out giảm mạnh MAE từ **`42.93 ms` → `34.08 ms`**, `<= 50ms` tăng từ `72.3%` → **`83.6%`**).
- `c_cls1_x_is_e = +1.0849`, `a_is_e = +0.9809`, `a_mel_flux_at = +0.9576`: Bắt xung bật năng lượng cho âm tắc (*b, p, t, d, đ, c, k* đạt `MAE = 24.89 ms`, `p50 = 13.0 ms`, `93.6% <= 50ms` trên Hold-out).
- `f_g1_gauss = +0.7338`, `f_g1_lin = -0.6898`: Lực hút Gaussian chuẩn vào phách chia nhỏ khi $\rho > 0.35$.

---

## 4. Vận hành & Fallback An Toàn

- **Mặc định (`--scorer-mode auto`):** Tự kích hoạt Joint Scoring Viterbi 2 vòng khi có `joint_weights.json`.
- **Fallback tức thì về bộ rule cũ (không cần sửa code):** Đặt biến môi trường `KARASTUDIO_JOINT_SCORER=0` hoặc truyền `--scorer-mode rules`.
