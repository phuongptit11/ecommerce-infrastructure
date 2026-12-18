#!/bin/bash

# ==============================================================================
# KỊCH BẢN SAO LƯU CƠ SỞ DỮ LIỆU CLOUD (NEON POSTGRESQL) - AURAMALL
# Dự án: Thiết kế hạ tầng CNTT cho hệ thống Thương mại Điện tử (Đề tài 07)
# Thực hiện: SV3 (Database) - Mạc Đức Dương
# ==============================================================================

# pipefail: pg_dump lỗi thì dừng ngay. Thiếu nó, "pg_dump | gzip" vẫn báo thành công với file rỗng,
# rồi bước 5 xóa các bản sao lưu cũ còn tốt.
set -eo pipefail

# 1. Nạp biến môi trường từ file .env (nếu có)
#    Chỉ đọc 3 biến cần dùng: giá trị khác có dấu cách (vd MAIL_FROM=AuraMall <...>)
#    làm lệnh export $(... | xargs) cũ báo lỗi và dừng script.
if [ -f .env ]; then
    for v in DATABASE_URL_UNPOOLED RENDER_DB_URL DATABASE_URL; do
        # Biến không có trong .env thì grep trả mã lỗi: bỏ qua, xét biến kế tiếp.
        # Thiếu "|| true" thì với pipefail, script thoát im lặng (mã 1) khi .env thiếu một trong 3 biến
        val=$(grep -m1 "^${v}=" .env | cut -d= -f2- | tr -d '\r') || true
        val=${val#\"}; val=${val%\"}
        if [ -n "$val" ]; then export "$v=$val"; fi
    done
fi

# 2. Kiểm tra chuỗi kết nối Cloud Database (ưu tiên tham số $1, rồi DATABASE_URL_UNPOOLED của Neon, RENDER_DB_URL, DATABASE_URL)
CLOUD_DB_URL="${1:-${DATABASE_URL_UNPOOLED:-${RENDER_DB_URL:-$DATABASE_URL}}}"

if [ -z "$CLOUD_DB_URL" ]; then
    echo "======================================================================"
    echo "LỖI: Chưa cấu hình chuỗi kết nối CSDL cloud!"
    echo "Cách 1: Khai báo vào file .env (Neon > Connect, tắt Connection pooling):"
    echo "  DATABASE_URL_UNPOOLED=\"postgresql://USER:MAT_KHAU@HOST/DB?sslmode=require\""
    echo "Cách 2: Truyền trực tiếp URL vào tham số lệnh:"
    echo "  bash scripts/backup-cloud.sh \"postgresql://...\""
    echo "======================================================================"
    exit 1
fi

# Tự động bổ sung ?sslmode=require nếu chưa có (Neon bắt buộc SSL)
if [[ "$CLOUD_DB_URL" != *"sslmode="* ]]; then
    if [[ "$CLOUD_DB_URL" == *"?"* ]]; then
        CLOUD_DB_URL="${CLOUD_DB_URL}&sslmode=require"
    else
        CLOUD_DB_URL="${CLOUD_DB_URL}?sslmode=require"
    fi
fi

BACKUP_DIR="./database/backups"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_FILE="${BACKUP_DIR}/auramall_render_backup_${TIMESTAMP}.sql.gz"
RETENTION_DAYS=7
PG_IMAGE="postgres:18-alpine" # pg_dump phải mới bằng hoặc hơn máy chủ (Neon đang chạy PostgreSQL 18)

mkdir -p "$BACKUP_DIR"

echo ">>> [CLOUD BACKUP] Đang kết nối tới CSDL cloud (Neon) qua Internet..."
echo ">>> Mục tiêu: Sao lưu toàn phần CSDL phục vụ website https://duytu205.id.vn"

# 3. Thực thi pg_dump logic stream qua Docker container
if ! docker run --rm -i "$PG_IMAGE" \
    pg_dump "$CLOUD_DB_URL" --clean --if-exists --no-owner | gzip > "$BACKUP_FILE"; then
    echo ">>> [LỖI] pg_dump thất bại. Đã xóa file dở, giữ nguyên các bản sao lưu cũ."
    rm -f "$BACKUP_FILE"
    exit 1
fi

# 4. Kiểm tra tính toàn vẹn (Validation)
if gzip -t "$BACKUP_FILE"; then
    FILE_SIZE=$(du -h "$BACKUP_FILE" | cut -f1)
    echo ">>> [THÀNH CÔNG] Bản sao lưu Cloud toàn vẹn: $BACKUP_FILE ($FILE_SIZE)"
else
    echo ">>> [LỖI] Quá trình nén thất bại hoặc file hỏng. Đang xóa file lỗi..."
    rm -f "$BACKUP_FILE"
    exit 1
fi

# 5. Dọn dẹp bản sao lưu cũ > 7 ngày
find "$BACKUP_DIR" -type f -name "auramall_render_backup_*.sql.gz" -mtime +$RETENTION_DAYS -exec rm -f {} \;

echo ">>> HOÀN TẤT SAO LƯU CSDL CLOUD!"
