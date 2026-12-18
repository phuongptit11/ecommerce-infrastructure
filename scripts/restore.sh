#!/bin/bash

# Dừng kịch bản nếu có lỗi xảy ra, kể cả khi gunzip lỗi (file nén hỏng) trong "gunzip | psql"
set -eo pipefail

# 1. Nạp biến DB_* từ file .env (nếu có)
#    Chỉ đọc 3 biến cần dùng: giá trị khác có dấu cách (vd MAIL_FROM=AuraMall <...>)
#    làm lệnh export $(... | xargs) cũ báo lỗi và dừng script.
if [ -f .env ]; then
    for v in DB_NAME DB_USER DB_PASSWORD; do
        # Biến không có trong .env thì grep trả mã lỗi: bỏ qua để dùng giá trị mặc định
        val=$(grep -m1 "^${v}=" .env | cut -d= -f2- | tr -d '\r') || true
        val=${val#\"}; val=${val%\"}
        if [ -n "$val" ]; then export "$v=$val"; fi
    done
fi

# 2. Cấu hình thông số với giá trị mặc định
CONTAINER_NAME="ecommerce_database"
DB_NAME="${DB_NAME:-ecommerce_db}"
DB_USER="${DB_USER:-ecommerce_user}"
DB_PASSWORD="${DB_PASSWORD:-ecommerce_secret}"

BACKUP_FILE="$1"

# 3. Kiểm tra tham số đầu vào
if [ -z "$BACKUP_FILE" ]; then
    echo "Lỗi: Vui lòng cung cấp đường dẫn đến tệp sao lưu."
    echo "Cách dùng: bash scripts/restore.sh ./database/backups/<TEN_TEP_BACKUP>.sql.gz"
    exit 1
fi

# Kiểm tra tệp sao lưu có tồn tại không
if [ ! -f "$BACKUP_FILE" ]; then
    echo "Lỗi: Không tìm thấy tệp '$BACKUP_FILE'."
    exit 1
fi

# Kiểm tra trạng thái container
# Không dùng "docker ps | grep -q": với pipefail, grep -q thoát sớm có thể làm docker ps lỗi và báo sai
if ! grep -q "^${CONTAINER_NAME}$" < <(docker ps --format '{{.Names}}'); then
    echo "Lỗi: Container '${CONTAINER_NAME}' chưa chạy. Vui lòng khởi động hệ thống bằng: docker compose up -d"
    exit 1
fi

# 4. Cảnh báo an toàn (Theo mục 4.1 của tài liệu)
echo "CẢNH BÁO: Thao tác này sẽ GHI ĐÈ TOÀN BỘ dữ liệu hiện tại của CSDL '${DB_NAME}'!"
read -p "Bạn có chắc chắn muốn phục hồi từ tệp '$BACKUP_FILE' không? (y/N): " confirm

if [[ "$confirm" != "y" && "$confirm" != "Y" ]]; then
    echo "Đã hủy thao tác phục hồi."
    exit 0
fi

echo "Đang nạp dữ liệu từ '$BACKUP_FILE' vào cơ sở dữ liệu..."

# 5. Xử lý nạp dữ liệu (Hỗ trợ cả file nén .gz và file raw .sql)
#    --single-transaction: lỗi giữa chừng thì hoàn tác hết, dữ liệu đang có vẫn nguyên vẹn
if [[ "$BACKUP_FILE" == *.gz ]]; then
    gunzip -c "$BACKUP_FILE" | docker exec -i -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
        psql --single-transaction -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" > /dev/null
else
    docker exec -i -e PGPASSWORD="$DB_PASSWORD" "$CONTAINER_NAME" \
        psql --single-transaction -v ON_ERROR_STOP=1 -U "$DB_USER" -d "$DB_NAME" < "$BACKUP_FILE" > /dev/null
fi

# Khởi động lại Backend để đồng bộ các connection pool hoặc cache (nếu cần)
echo "Đang khởi động lại Backend để đồng bộ dữ liệu..."
docker compose restart backend

echo "Hoàn tất phục hồi dữ liệu thành công!"