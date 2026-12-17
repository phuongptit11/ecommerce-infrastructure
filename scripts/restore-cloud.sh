#!/bin/bash

# ==============================================================================
# KỊCH BẢN PHỤC HỒI CƠ SỞ DỮ LIỆU CLOUD (NEON POSTGRESQL) - AURAMALL
# Dự án: Thiết kế hạ tầng CNTT cho hệ thống Thương mại Điện tử (Đề tài 07)
# Thực hiện: SV3 (Database) - Mạc Đức Dương
# ==============================================================================

# pipefail: "gunzip | grep | psql" báo lỗi cả khi file nén hỏng, không chỉ khi psql lỗi
set -eo pipefail

# 1. Nạp biến môi trường từ file .env (nếu có)
#    Chỉ đọc 3 biến cần dùng: giá trị khác có dấu cách (vd MAIL_FROM=AuraMall <...>)
#    làm lệnh export $(... | xargs) cũ báo lỗi và dừng script.
if [ -f .env ]; then
    for v in DATABASE_URL_UNPOOLED RENDER_DB_URL DATABASE_URL; do
        # Biến không có trong .env thì grep trả mã lỗi: bỏ qua, xét biến kế tiếp
        val=$(grep -m1 "^${v}=" .env | cut -d= -f2- | tr -d '\r') || true
        val=${val#\"}; val=${val%\"}
        if [ -n "$val" ]; then export "$v=$val"; fi
    done
fi

BACKUP_FILE="$1"
CLOUD_DB_URL="${2:-${DATABASE_URL_UNPOOLED:-${RENDER_DB_URL:-$DATABASE_URL}}}"

# 2. Kiểm tra tham số đầu vào
if [ -z "$BACKUP_FILE" ]; then
    echo "======================================================================"
    echo "Lỗi: Vui lòng cung cấp đường dẫn đến tệp sao lưu."
    echo "Cách dùng: bash scripts/restore-cloud.sh ./database/backups/<TEN_TEP_BACKUP>.sql.gz"
    echo "======================================================================"
    exit 1
fi

if [ ! -f "$BACKUP_FILE" ]; then
    echo "Lỗi: Không tìm thấy tệp '$BACKUP_FILE'."
    exit 1
fi

if [ -z "$CLOUD_DB_URL" ]; then
    echo "======================================================================"
    echo "LỖI: Chưa cấu hình chuỗi kết nối CSDL cloud!"
    echo "Cách 1: Khai báo vào file .env: DATABASE_URL_UNPOOLED=\"postgresql://...\" (Neon > Connect, tắt Connection pooling)"
    echo "Cách 2: Truyền URL vào tham số thứ 2: bash scripts/restore-cloud.sh <file> \"<url>\""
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

# 3. Cảnh báo an toàn tuyệt đối
echo "======================================================================"
echo "⚠️  CẢNH BÁO: THAO TÁC NÀY SẼ GHI ĐÈ / PHỤC HỒI CƠ SỞ DỮ LIỆU"
echo "    TRỰC TIẾP TRÊN CLOUD ĐANG PHỤC VỤ https://duytu205.id.vn!"
echo "======================================================================"
read -p "Bạn có chắc chắn muốn phục hồi từ tệp '$BACKUP_FILE' không? (y/N): " confirm

if [[ "$confirm" != "y" && "$confirm" != "Y" ]]; then
    echo ">>> Đã hủy thao tác phục hồi."
    exit 0
fi

START_TIME=$(date +%s%N 2>/dev/null || date +%s)
echo ">>> [CLOUD RESTORE] Đang giải nén luồng và nạp dữ liệu lên cloud qua Internet..."

# 4. Thực thi nạp dữ liệu vào Cloud (lọc bỏ các câu lệnh yêu cầu quyền role postgres, và tham số pg_attver
#    riêng của Render mà PostgreSQL ở nơi khác báo "unrecognized parameter")
# FILTER_CMD="grep -vE '^(SET ROLE|ALTER[[:space:]]+.*OWNER[[:space:]]+TO[[:space:]]+postgres|ALTER[[:space:]]+DEFAULT[[:space:]]+PRIVILEGES[[:space:]]+FOR[[:space:]]+ROLE[[:space:]]+postgres|ALTER TABLE ONLY [^ ]+ ALTER COLUMN [^ ]+ SET [(]pg_attver=)'"
FILTER_CMD="grep -viE '^(SET ROLE|ALTER[[:space:]]+.*OWNER[[:space:]]+TO|ALTER[[:space:]]+DEFAULT[[:space:]]+PRIVILEGES|ALTER TABLE ONLY [^ ]+ ALTER COLUMN [^ ]+ SET [(]pg_attver=)'"

# psql cùng phiên bản với pg_dump trong backup-cloud.sh (bản sao lưu mới có lệnh mà psql cũ không hiểu).
# --single-transaction: lỗi giữa chừng thì hoàn tác hết, website vẫn giữ nguyên dữ liệu cũ
run_psql() {
    docker run --rm -i postgres:18-alpine psql --single-transaction -v ON_ERROR_STOP=1 "$CLOUD_DB_URL" > /dev/null
}

if [[ "$BACKUP_FILE" == *.gz ]]; then
    gunzip -c "$BACKUP_FILE" | eval "$FILTER_CMD" | run_psql
else
    eval "$FILTER_CMD" < "$BACKUP_FILE" | run_psql
fi

END_TIME=$(date +%s%N 2>/dev/null || date +%s)
echo ">>> [THÀNH CÔNG] Dữ liệu CSDL cloud đã được phục hồi hoàn tất!"
echo ">>> Hãy mở trình duyệt truy cập https://duytu205.id.vn và nhấn F5 để kiểm tra đơn hàng!"
