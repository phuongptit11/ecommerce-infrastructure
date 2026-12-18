# HƯỚNG DẪN CHẠY KIỂM THỬ 3 (KT3) VỚI CSDL NEON (THEO ĐÚNG LUỒNG DEMO RENDER CŨ)
**Dự án:** Hệ thống Thương mại Điện tử AuraMall (Đề tài 07)  
**Thư mục dự án:** `d:\Projects\ecommerce-infrastructure`  
**Môi trường CSDL:** Neon Serverless PostgreSQL (PostgreSQL 18)  
**Nguyên tắc:** Dùng nguyên bộ script có sẵn (`scripts/backup-cloud.sh`, `scripts/restore-cloud.sh`), **không sửa code dự án**

---

## 1. CẤU HÌNH CHUỖI KẾT NỐI NEON VÀO `.env` (CHỈ LÀM 1 LẦN)

1. Xin bạn **SV1** chuỗi kết nối **Direct / Unpooled** của Neon (Neon Console $\rightarrow$ **Connect** $\rightarrow$ tắt **Connection pooling**).  
   *(Lưu ý: Nếu bạn SV1 gửi chuỗi có `-pooler` trong tên host, chỉ cần xóa chữ `-pooler` đi).*
2. Mở file `.env` tại `d:\Projects\ecommerce-infrastructure\.env`, thay/thêm dòng:
   ```env
   DATABASE_URL_UNPOOLED="postgresql://<USER>:<PASSWORD>@<ENDPOINT_HOST>/<DB_NAME>?sslmode=require"
   ```
   *(Các script `backup-cloud.sh` và `restore-cloud.sh` ưu tiên đọc `DATABASE_URL_UNPOOLED` trước `RENDER_DB_URL`, nên không cần dùng `RENDER_DB_URL` nữa).*
3. Mở **Git Bash** (hoặc PowerShell) tại `d:\Projects\ecommerce-infrastructure`, đặt biến tạm `$NEON_URL` để gõ các lệnh kiểm tra nhanh:
   ```bash
   # Trên Git Bash:
   NEON_URL="postgresql://<USER>:<PASSWORD>@<ENDPOINT_HOST>/<DB_NAME>?sslmode=require"
   ```
   *(Nếu dùng PowerShell thì thay `NEON_URL=` thành `$NEON_URL = `).*

---

## 2. QUY TRÌNH 5 BƯỚC CHẠY KT3 VỚI NEON (GIỐNG HỆT LUỒNG RENDER CŨ)

```
[ BƯỚC 1: Kiểm tra 3 đơn hàng mới nhất trên Neon (đã đặt ở KT1 trên web) ]
                              │
                              ▼
[ BƯỚC 2: Kích hoạt sao lưu ] ──> bash scripts/backup-cloud.sh ──> auramall_render_backup_*.sql.gz
                              │
                              ▼
[ BƯỚC 3: Giả lập thảm họa ] ──> TRUNCATE TABLE order_items, orders CASCADE; ──> F5 web MẤT ĐƠN!
                              │
                              ▼
[ BƯỚC 4: Kích hoạt phục hồi] ──> bash scripts/restore-cloud.sh ... (gõ 'y') ──> Đo thời gian RTO
                              │
                              ▼
[ BƯỚC 5: Đối soát phục hồi ] ──> SELECT 3 đơn hàng + F5 web ──> HỒI SINH ĐƠN HÀNG 100%!
```

### Bước 1: Kiểm tra 3 đơn hàng mới nhất trên Neon (Xác nhận đơn vừa đặt ở KT1)
```bash
docker run --rm -i postgres:18-alpine psql "$NEON_URL" -c "SELECT id, order_code, final_total, created_at FROM orders ORDER BY id DESC LIMIT 3;"
```
*Ghi nhớ mã `order_code` của đơn hàng mới nhất vừa đặt trên web.*

### Bước 2: Kích hoạt sao lưu toàn phần CSDL Neon
```bash
bash scripts/backup-cloud.sh
```
* Script tự đọc `DATABASE_URL_UNPOOLED` trong `.env`, dump toàn bộ CSDL Neon qua `postgres:18-alpine`, nén `.sql.gz` vào `./database/backups/` và kiểm tra `gzip -t`.
* Ghi lại tên file vừa tạo (ví dụ: `database/backups/auramall_render_backup_20261217_194500.sql.gz`).

### Bước 3: Giả lập thảm họa xóa sạch đơn hàng trên Neon
1. Xóa sạch bảng đơn hàng và chi tiết đơn hàng:
   ```bash
   docker run --rm -i postgres:18-alpine psql "$NEON_URL" -c "TRUNCATE TABLE order_items, orders CASCADE;"
   ```
2. Kiểm tra lại số lượng đơn hàng trên Neon (phải về `0`):
   ```bash
   docker run --rm -i postgres:18-alpine psql "$NEON_URL" -c "SELECT COUNT(*) FROM orders;"
   ```
3. **Kiểm tra trên Web / Postman:** Mở trang Lịch sử đơn hàng trên web nhấn **F5** (hoặc gọi API `GET /api/orders` bằng Postman) $\rightarrow$ **Danh sách đơn hàng trống hoàn toàn!**

### Bước 4: Phục hồi CSDL Neon từ file sao lưu vừa tạo (Đo RTO)
```bash
bash scripts/restore-cloud.sh database/backups/auramall_render_backup_20261217_194500.sql.gz
```
*(Thay đúng tên file ở Bước 2)*.  
Khi terminal hiện cảnh báo xác nhận, gõ **`y`** rồi nhấn **Enter**.  
*Script sẽ tự động giải nén, nạp dữ liệu lên Neon trong một transaction (`--single-transaction`) và in ra thời gian phục hồi (**RTO**).*

### Bước 5: Đối soát phục hồi (Data Integrity & Web Verification)
1. Kiểm tra lại 3 đơn hàng trên Neon qua Terminal:
   ```bash
   docker run --rm -i postgres:18-alpine psql "$NEON_URL" -c "SELECT id, order_code, final_total, created_at FROM orders ORDER BY id DESC LIMIT 3;"
   ```
2. **Kiểm tra trên Web / Postman:** Quay lại trình duyệt nhấn **F5** (hoặc gọi lại `GET /api/orders`) $\rightarrow$ **Đơn hàng ở Bước 1 hồi sinh nguyên vẹn 100%!**

---

## 3. LƯU Ý NHỎ KHI CHẠY DEMO

* **Bắt buộc bật Docker Desktop** trước khi chạy các lệnh trên (vì `backup-cloud.sh`, `restore-cloud.sh` và `psql` đều dùng image `postgres:18-alpine`).
* **Không dùng chuỗi `-pooler`** trong `DATABASE_URL_UNPOOLED` để tránh lỗi khi `pg_dump` / `psql`.
* **Nếu lỡ thao tác nhầm:** Không xóa file `.sql.gz` trong `database/backups/` cho đến khi Bước 5 đã đối soát thành công 100%.
