#!/bin/bash

set -e
# pipefail: lệnh "pg_dump | gzip" ở bước 4 báo lỗi cả khi pg_dump lỗi, không chỉ khi gzip lỗi
set -o pipefail

# 1. Nạp biến DB_* từ file .env (nếu có)
#    Chỉ đọc 3 biến cần dùng: giá trị khác có dấu cách (vd MAIL_FROM=AuraMall <...>)
#    làm lệnh export $(... | xargs) cũ báo lỗi và dừng script.
if [ -f .env ]; then
    for v in DB_NAME DB_USER DB_PASSWORD; do
        # Biến không có trong .env thì grep trả mã lỗi: bỏ qua để dùng giá trị mặc định
        val=$(grep -m1 "^${v}=" .env | cut -d= -f2- | tr -d '\r') || true
        val=${val#\"}; val=${val%\"}
        [ -n "$val" ] && export "$v=$val"
    done
fi

# 2. Cấu hình thông số với giá trị mặc định dự phòng
CONTAINER_NAME="ecommerce_database"
DB_NAME="${DB_NAME:-ecommerce_db}"
DB_USER="${DB_USER:-ecommerce_user}"
DB_PASSWORD="${DB_PASSWORD:-ecommerce_secret}"

BACKUP_DIR="./database/backups"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_FILE="${BACKUP_DIR}/auramall_backup_${TIMESTAMP}.sql.gz"
RETENTION_DAYS=7

# 3. Kiểm tra trạng thái container
# Không dùng "docker ps | grep -q": với pipefail, grep -q thoát sớm có thể làm docker ps lỗi và báo sai
if ! grep -q "^${CONTAINER_NAME}$" < <(docker ps --format '{{.Names}}'); then
    echo "Lỗi: Container '${CONTAINER_NAME}' chưa chạy. Vui lòng khởi động bằng: docker compose up -d"
    exit 1
fi

mkdir -p "$BACKUP_DIR"

echo "Đang sao lưu và nén CSDL '${DB_NAME}'..."

# 4. Ép nén gzip thời gian thực & Truyền mật khẩu an toàn
if ! docker exec -i -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
    pg_dump -U "$DB_USER" -d "$DB_NAME" --clean --if-exists --no-owner | gzip > "$BACKUP_FILE"; then
    echo "Lỗi: pg_dump thất bại (xem thông báo phía trên). Đang xóa bản sao lưu lỗi..."
    rm -f "$BACKUP_FILE"
    exit 1
fi

# 5. Kịch bản nghiệm thu tự động (Validation)
if gzip -t "$BACKUP_FILE"; then
    FILE_SIZE=$(du -h "$BACKUP_FILE" | cut -f1)
    echo "Sao lưu toàn vẹn: $BACKUP_FILE ($FILE_SIZE)"
else
    echo "Lỗi: Quá trình nén thất bại hoặc file hỏng. Đang xóa bản sao lưu lỗi..."
    rm -f "$BACKUP_FILE"
    exit 1
fi

# 6. Áp dụng chính sách lưu trữ (Xóa file rác cũ hơn 7 ngày)
echo "Đang dọn dẹp các bản sao lưu cũ hơn $RETENTION_DAYS ngày..."
find "$BACKUP_DIR" -type f -name "auramall_backup_*.sql.gz" -mtime +$RETENTION_DAYS -exec rm -f {} \;

echo "Hoàn tất kịch bản sao lưu!"