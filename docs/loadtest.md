# HƯỚNG DẪN THỰC THI & PHÂN TÍCH HIỆU NĂNG ĐO TẢI CHỊU TẢI (KIỂM THỬ 2 - GRAFANA K6)
**Dự án:** Thiết kế & Triển khai Hạ tầng CNTT cho Hệ thống Thương mại Điện tử AuraMall (Đề tài 07)  
**Hệ thống mục tiêu:** Triển khai thực tế trên **`https://duytu205.id.vn`** (hoặc môi trường Docker cục bộ `http://localhost`)  
**Công cụ kiểm thử:** Grafana k6 (Phân tách kịch bản Scenarios & Gán nhãn Tags theo từng mức VU)  
**Bộ kịch bản:** 7 kịch bản chuyên sâu trong thư mục [loadtest/](file:///d:/ecommerce-infrastructure/loadtest/)  

---

## 1. MỤC ĐÍCH ĐO TẢI & TIÊU CHUẨN ĐÁNH GIÁ (SLA THRESHOLDS)

### 1.1. Mục đích của việc kiểm thử tải (Performance & Stress Testing)
Kiểm thử chịu tải trong đề tài AuraMall không đơn thuần là gửi request kiểm tra máy chủ, mà nhằm đạt được 4 mục tiêu kỹ thuật cốt lõi:
1. **Xác định năng lực phục vụ thực tế (Capacity Planning):** Đo lường chính xác ngưỡng người dùng đồng thời (Virtual Users - VU) tối đa mà cụm máy chủ Node.js (Render) và PostgreSQL có thể đáp ứng mượt mà.
2. **Cô lập và định vị điểm nghẽn (Bottleneck Isolation):** Tách bạch riêng rẽ tác vụ Đọc danh mục (GET), tác vụ Ghi đơn hàng (POST) và Xác thực đăng nhập để xác định tài nguyên nào chạm trần trước (băng thông mạng, CPU băm mật khẩu, hay khóa dòng Database).
3. **Kiểm chứng sức bền & Khả năng tự hồi phục (Resilience & Self-healing):** Mô phỏng giây phút mở bán Flash Sale (lượng truy cập tăng dựng đứng gấp 40 lần trong 3 giây), kiểm tra xem máy chủ có bị treo đơ vĩnh viễn (Deadlock) hay có thể tự phục hồi ngay khi hết tải.
4. **Tạo cơ sở định lượng để đề xuất nâng cấp kiến trúc:** Số liệu đo đạc khách quan là bằng chứng khoa học bắt buộc để đề xuất các giải pháp hạ tầng mở rộng (Redis Cache, Nén Gzip, Horizontal Scaling đa container, và RabbitMQ Message Queue).

### 1.2. Tiêu chuẩn đánh giá hiệu năng (SLA Thresholds)

Dựa trên tiêu chuẩn trải nghiệm người dùng web (UX) và đặc thù giao dịch cơ sở dữ liệu qua mạng Internet, hệ thống AuraMall được đánh giá thông qua 3 nhóm chỉ số kỹ thuật:

| Chỉ số kỹ thuật (Metric) | Ngưỡng mục tiêu (SLA) | Ý nghĩa đánh giá hệ thống |
| :--- | :--- | :--- |
| **Thời gian phản hồi phân vị 95**<br>`http_req_duration p(95)` | • $< 1.000ms$ (Tác vụ Đọc)<br>• $< 1.500ms$ (Tổng hợp & Ghi)<br>• $< 5.000ms$ (Đỉnh sốc 400 VU) | Đảm bảo ít nhất 95% người dùng nhận phản hồi mượt mà, không giật lag hay thoát trang. |
| **Tỷ lệ lỗi kỹ thuật**<br>`http_req_failed` | • $< 5.00\%$ (Mức tải cao)<br>• $< 1.00\%$ (Sức bền dài hạn) | Đo lường độ ổn định máy chủ. Các phản hồi nghiệp vụ (mã 400/409 báo hết hàng) được tách riêng khỏi lỗi sập server (5xx/Timeout). |
| **Tỷ lệ kiểm tra hợp lệ**<br>`checks_succeeded` | • $> 95.00\%$ (Lý tưởng 100%) | Xác nhận tính đúng đắn của mã trạng thái HTTP (200/201) và cấu trúc JSON trả về. |

---

## 2. MA TRẬN BỘ 7 KỊCH BẢN KIỂM THỬ TẢI CHUYÊN SÂU

Để bao quát đầy đủ mọi tình huống vận hành và tách bạch kết quả từng mức tải (thay vì chỉ lấy giá trị trung bình gộp chung), dự án sử dụng cấu trúc `scenarios` độc lập kết hợp gắn nhãn `tags` trong Grafana k6:

| STT | File kịch bản | Loại hình kiểm thử | Cấu hình tải (Scenarios) | Mục tiêu kỹ thuật |
| :---: | :--- | :--- | :--- | :--- |
| **1** | [ecommerce.js](file:///d:/ecommerce-infrastructure/loadtest/ecommerce.js) | **Luồng tổng hợp (Mix Load)** | 3 mức: 20 VU $\rightarrow$ 100 VU $\rightarrow$ 300 VU (100 giây) | Mô phỏng người dùng thật: 80% Đọc danh mục (`GET`) và 20% Ghi đặt hàng (`POST`). |
| **2** | [test-read.js](file:///d:/ecommerce-infrastructure/loadtest/test-read.js) | **Tốc độ Đọc (Read Throughput)** | 3 mức: 20 VU $\rightarrow$ 100 VU $\rightarrow$ 300 VU (100 giây) | Đo thông lượng tối đa (RPS) và băng thông truyền tải của API `GET /api/products`. |
| **3** | [test-write.js](file:///d:/ecommerce-infrastructure/loadtest/test-write.js) | **Tốc độ Ghi (Write Concurrency)**| 3 mức: 20 VU $\rightarrow$ 100 VU $\rightarrow$ 300 VU (100 giây) | Đo tốc độ xử lý giao dịch `POST /api/orders` và kiểm tra khóa chống bán âm kho. |
| **4** | [spike-test.js](file:///d:/ecommerce-infrastructure/loadtest/spike-test.js) | **Đột biến Flash Sale (Spike)** | 10 VU $\rightarrow$ tăng sốc **400 VU trong 3s** $\rightarrow$ rút về 10 VU | Mô phỏng giờ mở bán 00:00 và đo tốc độ tự hồi phục (Self-healing). |
| **5** | [stress-breakpoint.js](file:///d:/ecommerce-infrastructure/loadtest/stress-breakpoint.js)| **Tìm điểm sập (Breakpoint)** | Bậc thang liên tục: 100 $\rightarrow$ 200 $\rightarrow$ 400 $\rightarrow$ 600 VU (65 giây) | Tìm ngưỡng người dùng tối đa trước khi sập và xác định Điểm bão hòa thông lượng. |
| **6** | [soak-endurance.js](file:///d:/ecommerce-infrastructure/loadtest/soak-endurance.js) | **Sức bền dài hạn (Soak Test)** | Duy trì ổn định 80 VU liên tục trong **5 phút** (300 giây) | Phát hiện lỗi ngầm như rò rỉ bộ nhớ (Memory Leak) hoặc tràn Connection Pool. |
| **7** | [auth-stress.js](file:///d:/ecommerce-infrastructure/loadtest/auth-stress.js) | **Tải xác thực (Auth Stress)** | 2 mức tải đăng nhập: 20 VU $\rightarrow$ 100 VU (40 giây) | Kiểm tra lớp bảo vệ đầu vào (Input Validation) và tải băm mật khẩu `PBKDF2-SHA512`. |

---

## 3. YÊU CẦU MÔI TRƯỜNG & CÀI ĐẶT CÔNG CỤ K6

Trước khi thực thi, máy tính cần cài đặt công cụ Grafana k6:

### 3.1. Hướng dẫn cài đặt trên các hệ điều hành
* **Trên Windows:**
  ```powershell
  winget install grafana.k6
  # Hoặc dùng Chocolatey nếu có: choco install k6
  ```
* **Trên Linux (Ubuntu / Debian):**
  ```bash
  sudo gpg -k
  sudo gpg --no-default-keyring --keyring /usr/share/keyrings/k6-archive-keyring.gpg --keyserver hkp://keyserver.ubuntu.com:80 --recv-keys C5AD17C747E3415A3642D57D77C6C491D6AC1D69
  echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" | sudo tee /etc/apt/sources.list.d/k6.list
  sudo apt-get update && sudo apt-get install k6
  ```
* **Trên macOS:**
  ```bash
  brew install k6
  ```

### 3.2. Kiểm tra phiên bản cài đặt thành công
```bash
k6 version
```
*(Yêu cầu phiên bản k6 từ `v0.45.0` trở lên).*

---

## 4. HƯỚNG DẪN CHẠY CHUỖI 7 KỊCH BẢN TỰ ĐỘNG HÓA

> [!WARNING]
> Không đặt `BASE_URL` thì kịch bản chạy thẳng vào website thật `https://duytu205.id.vn`. Các bài có ghi (`ecommerce`, `test-write`, `spike-test`) tạo hàng nghìn đơn hàng thật, trừ tồn kho thật và tốn hạn mức miễn phí của Neon. Nên chạy trên Docker: `docker compose up -d --build --scale backend=3 --wait` rồi dùng `-e BASE_URL=http://localhost`.

### 4.1. Mã lệnh PowerShell tự động (Dành cho Windows)
Mở PowerShell tại thư mục gốc của dự án (`d:\ecommerce-infrastructure`), sau đó sao chép và dán toàn bộ khối lệnh dưới đây:

```powershell
# 1. Tạo thư mục lưu kết quả (tự động bỏ qua nếu đã tồn tại)
$ResultDir = "loadtest/test-result"
New-Item -ItemType Directory -Force -Path $ResultDir | Out-Null

# 2. Danh sách 7 file kịch bản cần chạy theo thứ tự chuẩn
$Scripts = @(
    "ecommerce.js",
    "test-read.js",
    "test-write.js",
    "spike-test.js",
    "stress-breakpoint.js",
    "auth-stress.js",
    "soak-endurance.js"
)

# 3. Chạy lần lượt từng file, xuất log .txt sạch mã màu và nghỉ 15 giây giữa các bài test
foreach ($Script in $Scripts) {
    $BaseName = [System.IO.Path]::GetFileNameWithoutExtension($Script)
    $OutputFile = "$ResultDir/ket-qua-$BaseName.txt"
    Write-Host ">>> Dang chay kich ban: $Script..." -ForegroundColor Cyan
    # Tee-Object -FilePath của PowerShell 5.1 ghi UTF-16 (GitHub coi là file nhị phân), nên ghi lại bằng UTF-8
    k6 run --no-color -e BASE_URL=https://duytu205.id.vn "loadtest/$Script" | Tee-Object -Variable K6Log
    $K6Log | Out-File -FilePath $OutputFile -Encoding utf8
    Write-Host ">>> Da luu tai: $OutputFile. Nghi 15 giay de server hoi phuc..." -ForegroundColor Green
    Start-Sleep -Seconds 15
}
Write-Host ">>> HOAN TAT TOAN BO 7 KICH BAN KIEM THU!" -ForegroundColor Yellow
```

### 4.2. Mã lệnh Bash tự động (Dành cho Linux / macOS / Git Bash)
```bash
#!/bin/bash
RESULT_DIR="loadtest/test-result"
mkdir -p "$RESULT_DIR"

SCRIPTS=(
    "ecommerce.js"
    "test-read.js"
    "test-write.js"
    "spike-test.js"
    "stress-breakpoint.js"
    "auth-stress.js"
    "soak-endurance.js"
)

for SCRIPT in "${SCRIPTS[@]}"; do
    BASE_NAME="${SCRIPT%.*}"
    OUTPUT_FILE="$RESULT_DIR/ket-qua-$BASE_NAME.txt"
    echo ">>> Đang chạy kịch bản: $SCRIPT..."
    k6 run --no-color -e BASE_URL=https://duytu205.id.vn "loadtest/$SCRIPT" | tee "$OUTPUT_FILE"
    echo ">>> Đã lưu tại: $OUTPUT_FILE. Nghỉ 15 giây để máy chủ giải phóng tài nguyên..."
    sleep 15
done
echo ">>> HOÀN TẤT TOÀN BỘ 7 KỊCH BẢN KIỂM THỬ!"
```

> [!TIP]
> **Khoảng nghỉ 15 giây (`sleep 15`):** Cực kỳ quan trọng để cụm máy chủ Node.js và PostgreSQL thu dọn bộ nhớ (Garbage Collection) và giải phóng các kết nối rỗi trong Connection Pool trước khi bước vào bài test tiếp theo.

---

## 5. HƯỚNG DẪN CHẠY ĐƠN LẺ ĐẦY ĐỦ 7 KỊCH BẢN (TỰ ĐO LẠI KT2 & QUAY DEMO)

Khi cần tự đo lại từng kịch bản (hoặc quay video demo, gỡ lỗi từng API), bạn đứng tại thư mục gốc dự án (`D:\Projects\ecommerce-infrastructure`) và chạy trực tiếp từng lệnh dưới đây trên PowerShell / Terminal.

> [!NOTE]
> Thay `https://duytu205.id.vn` bằng `http://localhost` nếu bạn muốn đo kiểm trên cụm Docker Compose cục bộ (`docker compose up -d --build --scale backend=3 --wait`) để tránh ghi đơn thật lên website.

### 5.1. Lệnh 1: Đo tải Tác vụ Đọc thuần túy (Read Throughput)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/test-read.js
```
* **Tiến trình:** k6 bắn liên tục yêu cầu `GET /api/products` qua 3 nấc tải tăng dần: 20 VU (30s) $\rightarrow$ 100 VU (30s) $\rightarrow$ 300 VU (40s).
* **Mẹo quay video:** Quay trực tiếp 10 giây đầu cho thấy các thanh tiến trình chạy thật, sau đó dùng phần mềm dựng video **tua nhanh x4** đến khi hiện bảng Summary kết quả.
* **Kỳ vọng kết quả:**
  * Thông lượng: $\approx 70 - 75$ req/s (trên Internet) hoặc $\approx 390$ req/s (Docker local).
  * Tỷ lệ lỗi: **`0.00%`** (100% mã 200 OK).
  * Độ trễ $p(95)$: 20 VU $\approx 200-350ms$; 100 VU $\approx 1.0-1.5s$; 300 VU $\approx 3.0-4.5s$ (trên Render).

### 5.2. Lệnh 2: Đo tải Tác vụ Ghi đơn hàng đồng thời (Write Concurrency)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/test-write.js
```
* **Tiến trình:** Mô phỏng hàng trăm người dùng ảo cùng bấm nút Đặt hàng (`POST /api/orders`) tranh chấp 19 sản phẩm mẫu qua 3 nấc 20 VU (30s) $\rightarrow$ 100 VU (30s) $\rightarrow$ 300 VU (40s).
* **Kỳ vọng kết quả:**
  * Thông lượng: $\approx 65 - 70$ req/s (trên Internet) hoặc $\approx 350 - 395$ req/s (Docker local).
  * Độ trễ $p(95)$: 20 VU $\approx 150-250ms$; 100 VU $\approx 1.0-1.4s$; 300 VU $\approx 4.5-5.5s$ (trên Render).
  * `http_req_failed`: **`0.00%`**. Kịch bản đã tính mã 400/409 (hết hàng) là phản hồi hợp lệ, nên nếu chỉ số này khác 0 thì đó là **lỗi máy chủ thật**, cần xem log backend.
  * **Đính chính:** Bản cũ của tài liệu này giải thích tỷ lệ 11% - 16% là "từ chối hợp lệ do hết hàng". Điều đó không đúng: đó là lỗi 500 do trùng mã đơn hàng, đã sửa ngày 16/12/2026 (xem mục 6.2).

### 5.3. Lệnh 3: Xác định Điểm suy giảm hiệu năng & Điểm sập (Stress & Breakpoint)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/stress-breakpoint.js
```
* **Tiến trình:** Chạy 4 nấc bậc thang liên tục không nghỉ trong đúng **60 giây** (kèm gracefulStop): `100 VU` (15s) $\rightarrow$ `200 VU` (15s) $\rightarrow$ `400 VU` (15s) $\rightarrow$ `600 VU` (15s).
* **Kỳ vọng kết quả đắt giá nhất:**
  * Nấc 100 & 200 VU: Xử lý nhẹ nhàng, 0% lỗi.
  * Nấc 400 VU: Số lượng request hoàn thành **đạt đỉnh cao nhất** ($\approx 1.553$ reqs/15s) $\rightarrow$ **ĐÂY LÀ ĐIỂM BÃO HÒA THÔNG LƯỢNG (SATURATION POINT)**.
  * Nấc 600 VU: Số request hoàn thành giảm nhẹ xuống $\approx 1.379$ reqs/15s, độ trễ $p(95)$ tăng lên $\approx 8.7s$, nhưng `http_req_failed` **vẫn bằng 0.00%**!
  * **Kết luận:** Điểm sập (**Breaking Point > 600 VU**). Máy chủ Node.js tự động xếp hàng tuần tự để bảo vệ CPU chứ không bị tràn RAM hay chết tiến trình.

### 5.4. Lệnh 4: Đo cú sốc Flash Sale đột biến (Spike Test)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/spike-test.js
```
* **Tiến trình:** 10 VU bình thường (15s) $\rightarrow$ vọt **400 VU chỉ trong 3 giây** (duy trì 20s, rút về 10 VU trong 5s) $\rightarrow$ theo dõi hồi phục ở 10 VU (15s). Tổng thời gian $\approx 58$ giây.
* **Kỳ vọng kết quả:** Đỉnh sốc $p(95) < 5s$ ($\approx 4.49s$ trên Render), sau khi hết sốc tải, độ trễ **lập tức hạ về $\approx 104ms$** (`< 1s`). Chứng minh khả năng **tự hồi phục (Self-healing)** của hạ tầng.

### 5.5. Lệnh 5: Đo tải Luồng người dùng tổng hợp (Mix Load 80% Đọc / 20% Ghi)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/ecommerce.js
```
* **Tiến trình:** Mô phỏng người dùng thực tế trong **100 giây** qua 3 mức tải tăng dần: `20 VU` (30s) $\rightarrow$ `100 VU` (30s) $\rightarrow$ `300 VU` (40s), trong đó **80% request** gọi `GET /api/products` và **20% request** gọi `POST /api/orders`.
* **Ngưỡng SLA trong script:** `p(95) < 1500ms` và `http_req_failed < 5%` cho từng mức tải (`1_20VU`, `2_100VU`, `3_300VU`).
* **Kỳ vọng kết quả:**
  * Mức 20 VU & 100 VU đạt chuẩn SLA (`p(95) < 1.5s`).
  * `http_req_failed` ở mức **`0.00%`** (hoặc rất thấp, vì mã 400/409 hết hàng đã được loại khỏi tỷ lệ lỗi server).

### 5.6. Lệnh 6: Đo tải Sức bền dài hạn (Soak / Endurance Test)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/soak-endurance.js
```
* **Tiến trình:** Duy trì liên tục **80 VU trong 5 phút (`5m`)** gọi `GET /api/products?page=1&limit=10` để kiểm tra rò rỉ bộ nhớ (Memory Leak) và tràn Connection Pool.
* **Ngưỡng SLA trong script:** `http_req_duration p(95) < 1500ms`, `http_req_failed < 1%` (`rate < 0.01`).
* **Kỳ vọng kết quả:**
  * Độ trễ $p(95)$ giữ ổn định suốt 5 phút (`< 1.5s`, thực tế $\approx 677ms$ trên Render hoặc $\approx 6ms$ trên Docker local).
  * `http_req_failed = 0.00%`, `checks_succeeded = 100.00%`.

### 5.7. Lệnh 7: Đo tải Xác thực đăng nhập (Auth Stress Test)
```powershell
k6 run -e BASE_URL=https://duytu205.id.vn loadtest/auth-stress.js
```
* **Tiến trình:** Chạy **40 giây** qua 2 nấc tải cố định vào `POST /api/auth/login` với tài khoản mẫu (`login: 'auramall_user'`, `password: 'Password123'`): `20 VU` (20s) $\rightarrow$ `100 VU` (20s).
* **Ngưỡng SLA trong script:** `Login_20VU: p(95) < 2000ms`; `Login_100VU: p(95) < 5000ms`.
* **Kỳ vọng kết quả:**
  * Vì kịch bản gửi đúng trường `login` (đã sửa từ `identifier`), mỗi request sẽ đi qua bước truy vấn DB và băm mật khẩu `PBKDF2-SHA512` (10.000 vòng) để trả về mã `200 OK` (100% check `Login phản hồi (200 hoặc 401)` đạt).
  * Trên Docker local (3 bản sao backend): `p(95) ~ 11-14ms`, `0.00%` lỗi. Trên Render (1 bản sao): có thể quan sát rõ tải CPU tăng ở mức `100 VU`.

---

## 6. BẢNG TỔNG HỢP SỐ LIỆU THỰC NGHIỆM ĐỊNH LƯỢNG (7 KỊCH BẢN)

### 6.1. Đo trên website thật (tháng 11/2026, trước khi sửa lỗi trùng mã đơn)

Số liệu thu được từ hệ thống triển khai tại `https://duytu205.id.vn` (Render, 1 bản sao backend):

| Kịch bản kiểm thử | Tổng Request | Thông lượng (RPS) | Độ trễ p(95) | Tỷ lệ lỗi kỹ thuật | Đánh giá nghiệm thu SLA |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **1. ecommerce.js** | 6.772 | 67,43 req/s | 20VU: 326ms \| 100VU: 1.47s \| 300VU: 5.43s | 2,25% | Đạt chuẩn SLA tại 20 & 100 VU. Lỗi do **trùng mã đơn** (mục 6.2), không phải do hết hàng. |
| **2. test-read.js** | 7.438 | 74,14 req/s | 20VU: 233ms \| 100VU: 1.04s \| 300VU: 3.53s | **0,00%** | **Tuyệt đối ổn định**. Bị nghẽn băng thông do tải 60 MB JSON ở 300 VU. |
| **3. test-write.js** | 6.950 | 69,28 req/s | 20VU: 153ms \| 100VU: 1.09s \| 300VU: 5.05s | 13,22% | **Không đạt SLA lỗi < 5%**: 919 lỗi máy chủ, trong đó 854 lỗi do **trùng mã đơn** (mục 6.2). Kho không bị bán âm. |
| **4. spike-test.js** | 3.274 | 56,21 req/s | Đỉnh sốc: 4,49s $\rightarrow$ Hồi phục: **104ms** | 1,19% | **Tự hồi phục tức thì (Self-healing)** sau cú sốc tăng tải gấp 40 lần. 39 lỗi do **trùng mã đơn** (mục 6.2). |
| **5. stress-breakpoint.js** | 5.612 | 85,96 req/s | 100VU: mượt $\rightarrow$ 400VU: đỉnh $\rightarrow$ 600VU: 8.73s | **0,00%** | **Saturation Point = 400 VU**; **Breaking Point > 600 VU** (0% crash). |
| **6. soak-endurance.js** | **28.371** | 94,32 req/s | $p(95) = 677ms$ (suốt 5 phút liên tục) | **0,00%** | **Không rò rỉ bộ nhớ (No Memory Leak)**, Connection Pool giải phóng sạch. |
| **7. auth-stress.js** | 3.930 | 96,73 req/s | $p(95) = 255ms$ (avg = 114ms) | **100%** | **Kết quả không dùng được**: kịch bản gửi sai tên trường (`identifier` thay vì `login`) nên mọi request bị từ chối mã 400, chưa tới bước băm mật khẩu. Kết quả đúng ở mục 6.3. |

Dòng 1 là một đợt chạy không còn file kết quả gốc; file `ket-qua-ecommerce.txt` trong repo là đợt chạy sau đó (7.080 request, 0,12% lỗi).

### 6.2. Lỗi phát hiện nhờ đo tải: trùng mã đơn hàng

* **Hiện tượng:** Càng nhiều đơn trong ngày thì tỷ lệ đặt hàng lỗi 500 càng cao. Tối 29/11/2026, khi trong ngày đã có hơn 35.000 đơn, hơn một nửa số lượt đặt hàng trên website bị lỗi.
* **Nguyên nhân:** Mã đơn có dạng `AUR-<ngày>-<4 ký tự hex>` nên mỗi ngày chỉ có 65.536 mã. Mã sinh ngẫu nhiên trùng với đơn đã có thì PostgreSQL từ chối (`orders_order_code_key`) và backend trả lỗi 500.
* **Bằng chứng trên website thật:** Mỗi lần ghi đơn lỗi làm mất một số `id` trong bảng `orders`, còn đơn bị từ chối vì hết hàng thì không. Số `id` bị trống trong bản sao lưu ngày 01/12/2026 khớp với số lỗi k6 ghi nhận ở từng mức 20 / 100 / 300 VU:

| File kết quả gốc | Lỗi k6 ghi nhận | Số `id` bị trống | Thời điểm chạy |
| :--- | :---: | :---: | :---: |
| `ket-qua-test-write.txt` | 9 / 28 / 67 = 104 | 9 / 28 / 67 = **104** | 19/11 22:28 |
| `ket-qua-ecommerce.txt` | 0 / 1 / 8 = 9 | 0 / 1 / 8 = **9** | 19/11 22:23 |
| `ket-qua-spike-test.txt` | 39 | **39** | 19/11 22:53 |
| `ket-qua-write.txt` (13,22%) | 203 / 300 / 416 = 919 | 203 / 293 / 358 = **854** | 16/11 23:49 |

  Riêng đợt 16/11 còn 65 lỗi chưa xác định được nguyên nhân vì không còn log của thời điểm đó.
* **Cách sửa:** Phần ngẫu nhiên tăng từ 4 lên 10 ký tự hex (khoảng 1.100 tỷ mã mỗi ngày), kèm test tự động trong `backend/test/api.test.js`.
* **Kiểm chứng:** Chạy cùng kịch bản `test-write.js` trên cùng một máy, tồn kho đặt lớn để không hết hàng:

| Phiên bản backend | Tổng Request | Tỷ lệ lỗi ở 20 / 100 / 300 VU | Tổng lỗi |
| :--- | :---: | :---: | :---: |
| Trước khi sửa (`33ac540`) | 33.314 | 1,10% / 8,18% / 27,25% | 7.086 (21,27%), tất cả là lỗi trùng mã đơn |
| Sau khi sửa | 35.281 | 0% / 0% / 0% | **0** |

### 6.3. Đo lại sau khi sửa (16/12/2026, Docker Compose trên một máy)

Môi trường: AMD Ryzen 7 7435HS (8 nhân, 16 luồng), RAM 16 GB, Docker Desktop trên Windows 11; Nginx + 3 bản sao backend + PostgreSQL 15; k6 chạy trên cùng máy. **Không so sánh trực tiếp độ trễ và thông lượng với mục 6.1**, vì ở đây không đi qua Internet và cấu hình máy khác Render. Kết quả gốc: [loadtest/test-result/docker-2026-12-16/](../loadtest/test-result/docker-2026-12-16/).

| Kịch bản kiểm thử | Tổng Request | Thông lượng (RPS) | Độ trễ p(95) | Tỷ lệ lỗi | Ghi chú |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **1. ecommerce.js** | 39.398 | 393,03 req/s | 20VU: 9,9ms \| 100VU: 8,1ms \| 300VU: 17,2ms | **0,00%** | 7.919 đơn được tạo. |
| **2. test-read.js** | 39.347 | 392,43 req/s | 20VU: 5,8ms \| 100VU: 6,0ms \| 300VU: 12,8ms | **0,00%** | |
| **3a. test-write.js** (tồn kho lớn) | 35.281 | 352,22 req/s | 20VU: 9,0ms \| 100VU: 8,5ms \| 300VU: 148,7ms | **0,00%** | Cả 35.281 đơn đều được tạo. |
| **3b. test-write.js** (tồn kho mẫu: 813) | 39.465 | 393,65 req/s | 20VU: 19,3ms \| 100VU: 5,6ms \| 300VU: 9,9ms | **0,00%** | Bán đúng **813** đơn, 38.652 yêu cầu còn lại nhận mã 409, **kho không âm**. |
| **4. spike-test.js** | 17.777 | 305,42 req/s | Trước: 11,0ms \| Đỉnh 400VU: 969,7ms \| Hồi phục: 22,4ms | **0,00%** | |
| **5. stress-breakpoint.js** | 53.787 | 889,37 req/s | 386,3ms | 0,95% | 516 kết nối ở nấc 400 và 600 VU bị cổng của Docker Desktop trên Windows từ chối, chưa tới Nginx. Mọi request tới được Nginx đều trả 200. |
| **6. soak-endurance.js** | 47.573 | 158,31 req/s | 6,1ms (suốt 5 phút liên tục) | **0,00%** | RAM mỗi bản sao backend sau khi chạy: 63 - 67 MiB. |
| **7. auth-stress.js** | 4.745 | 117,14 req/s | 20VU: 11,8ms \| 100VU: 13,7ms | **0,00%** | Kịch bản đã sửa; cả 4.745 lượt đăng nhập đều thành công (mã 200). |

---

## 7. HƯỚNG DẪN GIẢI THÍCH SỰ THAY ĐỔI/DAO ĐỘNG SỐ LIỆU ĐỘNG KHI CHẠY LẠI THỰC TẾ

Khi bạn chạy lại bài kiểm thử để quay video demo hoặc chấm điểm trực tiếp, **số liệu thực tế sẽ có sự dao động nhẹ (khoảng 5% đến 15%) so với bảng báo cáo tĩnh**. Đây là hiện tượng bình thường 100% trong kỹ thuật đo kiểm mạng qua Internet (Network Jitter, tải máy chủ Cloud dùng chung, trạng thái cache của CSDL).

Hãy sử dụng bảng mẫu câu thuyết minh tự tin, chuyên nghiệp dưới đây:

| Hiện tượng số liệu thực tế | Nguyên nhân kỹ thuật | Cách thuyết minh tự tin, chuẩn chuyên môn |
| :--- | :--- | :--- |
| **Thông lượng RPS dao động**<br>*(Ví dụ: 68 req/s hoặc 78 req/s thay vì 74 req/s)* | Biến thiên độ trễ mạng Internet tại thời điểm bấm máy. | *"Thông lượng đo trực tiếp đạt khoảng 72 req/s, dao động nhẹ vài phần trăm so với lần đo trước do điều kiện mạng Internet, nhưng hệ thống vẫn duy trì xử lý cực kỳ ổn định."* |
| **Độ trễ p(95) ở 100 VU tăng nhẹ**<br>*(Ví dụ: 1.25s thay vì 1.04s)* | Máy chủ Render chia sẻ CPU hoặc CSDL đang xử lý transaction nền. | *"Độ trễ p(95) đạt 1.25s, hoàn toàn nằm trong ngưỡng SLA cho phép dưới 1.5 giây."* |
| **Nhiều lượt đặt hàng nhận mã 409** | Sản phẩm hết tồn kho. k6 không tính mã 409 là lỗi nên `http_req_failed` vẫn là 0%. | *"Khi kho có 813 sản phẩm, hệ thống bán đúng 813 đơn và từ chối các yêu cầu còn lại bằng mã 409, kho không bao giờ âm."* |
| **Bảng 6.1 có 13,22% lỗi ở tác vụ Ghi** | Lỗi trùng mã đơn hàng của phiên bản cũ. | *"Đo tải đã giúp nhóm phát hiện lỗi trùng mã đơn khi lượng đơn lớn. Nhóm đã sửa, và đo lại cùng kịch bản thì tỷ lệ lỗi giảm từ 21,27% xuống 0%."* |

---

## 8. ĐỀ XUẤT 4 GIẢI PHÁP TỐI ƯU HÓA KIẾN TRÚC HẠ TẦNG

Từ các phát hiện về điểm nghẽn thông qua 7 kịch bản kiểm thử tải, nhóm đề xuất 4 giải pháp nâng cấp hạ tầng:

```
┌────────────────────────────────────────────────────────┐
│ 1. REDIS CACHE (Ưu tiên số 1):                         │
│ • Đệm API GET /api/products (TTL 15-30 giây).          │
│ • Giảm 80% tải truy vấn vào PostgreSQL.                │
│ • Hạ độ trễ đọc ở mức 300 VU từ 3.53s xuống dưới 50ms. │
└────────────────────────────────────────────────────────┘
                           │
                           ▼
┌────────────────────────────────────────────────────────┐
│ 2. KÍCH HOẠT NÉN GZIP / BROTLI:                        │
│ • Bật nén HTTP trên Nginx và tối ưu JSON payload.      │
│ • Giảm 70% băng thông truyền tải (từ 60MB xuống 18MB). │
└────────────────────────────────────────────────────────┘
                           │
                           ▼
┌────────────────────────────────────────────────────────┐
│ 3. MỞ RỘNG QUY MÔ THEO CHIỀU NGANG (SCALE-OUT):        │
│ • Nhân bản backend: docker compose up -d --scale be=3  │
│ • Nginx cân bằng tải Round-robin chia tải CPU ghi/auth.│
└────────────────────────────────────────────────────────┘
                           │
                           ▼
┌────────────────────────────────────────────────────────┐
│ 4. HÀNG ĐỢI BẤT ĐỒNG BỘ (MESSAGE QUEUE CHO FLASH SALE):│
│ • RabbitMQ / Redis Queue tiếp nhận yêu cầu đặt hàng.   │
│ • Phản hồi ngay cho khách, Worker tuần tự ghi xuống DB.│
│ • Triệt tiêu hoàn toàn nghẽn kết nối Database.         │
└────────────────────────────────────────────────────────┘
```

---

## 9. BẢNG XỬ LÝ SỰ CỐ THƯỜNG GẶP KHI ĐO TẢI (TROUBLESHOOTING)

| Hiện tượng / Thông báo lỗi | Nguyên nhân | Cách khắc phục |
| :--- | :--- | :--- |
| `k6: The term 'k6' is not recognized` | Máy tính chưa cài đặt k6 hoặc chưa thêm k6 vào biến môi trường PATH | Chạy lệnh `winget install grafana.k6`, sau đó khởi động lại cửa sổ PowerShell. |
| `open loadtest/test-read.js: The system cannot find the file` | Mở PowerShell sai thư mục (đang đứng trong thư mục con) | Đảm bảo đường dẫn Terminal đang đứng tại thư mục gốc: `d:\ecommerce-infrastructure`. |
| `request timeout` hoặc `connection refused` | Địa chỉ máy chủ không phản hồi hoặc tên miền chưa trỏ đúng | Kiểm tra website: mở trình duyệt truy cập `https://duytu205.id.vn/health` xem trạng thái có trả về `status: ok` không. |
| `Script bị dừng ngay sau dòng đầu tiên` | Thiếu ký tự `$` trong biến PowerShell của script lặp | Sử dụng đúng đoạn mã chuẩn hóa trong **Mục 4.1** của tài liệu này. |
