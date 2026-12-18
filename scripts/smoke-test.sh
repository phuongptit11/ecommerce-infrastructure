#!/usr/bin/env bash
# Kiểm tra nhanh hệ thống 3 tầng sau khi dựng bằng docker compose: gọi qua Nginx như người dùng thật
# và xác nhận Nginx chia tải cho đủ các bản sao backend. CI chạy script này sau "docker compose up".
#
#   bash scripts/smoke-test.sh [địa_chỉ_web] [số_bản_sao_backend]
#   vd: docker compose up -d --build --scale backend=3 --wait && bash scripts/smoke-test.sh http://localhost 3
#
# Biến COMPOSE: lệnh docker compose đang dùng (mặc định "docker compose"), để đọc log Nginx đúng project.

set -euo pipefail

BASE_URL="${1:-http://localhost}"
REPLICAS="${2:-1}"
COMPOSE="${COMPOSE:-docker compose}"

# Kiểm tra JSON bằng Node (có sẵn trên máy dev và runner CI, không cần cài jq).
# $1: mô tả, $2: biểu thức JavaScript trên biến body
check_json() {
    node -e "
      let s = '';
      process.stdin.on('data', (d) => (s += d)).on('end', () => {
        let body;
        try { body = JSON.parse(s); } catch { body = null; }
        if (!body || !($2)) { console.error('LỖI: $1 ->', s.slice(0, 300)); process.exit(1); }
        console.log('OK:  $1');
      });"
}

curl -fsS "$BASE_URL/health" |
    check_json "Backend và CSDL sẵn sàng (/health)" "body.status === 'UP' && body.database === 'CONNECTED'"

curl -fsS "$BASE_URL/api/products?limit=1" |
    check_json "Lấy danh sách sản phẩm từ dữ liệu mẫu" "body.status === 'success' && body.data.length === 1"

curl -fsS -X POST "$BASE_URL/api/auth/login" -H 'content-type: application/json' \
    -d '{"login":"auramall_user","password":"Password123"}' |
    check_json "Đăng nhập tài khoản mẫu auramall_user" "typeof body.token === 'string' && body.user.role === 'user'"

# Token admin giả ký bằng khóa mặc định cũ (đã công khai trên GitHub) phải bị từ chối với 401.
# 200 hoặc 404 nghĩa là chữ ký hợp lệ: hệ thống đang chạy bằng khóa đã lộ.
forged=$(node -e "
  const crypto = require('crypto');
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const unsigned = enc({ alg: 'HS256', typ: 'JWT' }) + '.' +
    enc({ userId: 3, username: 'auramall_admin', exp: Math.floor(Date.now() / 1000) + 600 });
  const sig = crypto.createHmac('sha256', 'auramall_jwt_secret_ecommerce_2026').update(unsigned).digest('base64url');
  console.log(unsigned + '.' + sig);")
status=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $forged" "$BASE_URL/api/auth/me")
if [ "$status" != 401 ]; then
    echo "LỖI: token ký bằng khóa cũ đã lộ vẫn được chấp nhận (HTTP $status), hãy đặt JWT_SECRET mới" >&2
    exit 1
fi
echo "OK:  Từ chối token admin giả ký bằng khóa cũ đã lộ"

curl -fsS "$BASE_URL/" | grep -qi '<html' && echo "OK:  Nginx phục vụ giao diện web"
curl -fsSI "$BASE_URL/" | grep -qi '^x-frame-options: *deny' && echo "OK:  Nginx gắn header bảo mật X-Frame-Options"

if [ "$REPLICAS" -gt 1 ]; then
    for _ in $(seq 1 $((REPLICAS * 10))); do
        curl -fsS -o /dev/null "$BASE_URL/api/categories"
    done
    # Log Nginx ghi địa chỉ bản sao backend đã xử lý từng request (upstream=IP:5000)
    seen=$($COMPOSE logs nginx --no-log-prefix 2>/dev/null | grep -o 'upstream=[0-9.]*:5000' | sort -u | wc -l)
    if [ "$((seen))" -lt "$REPLICAS" ]; then
        echo "LỖI: Nginx chỉ chia tải cho $((seen))/$REPLICAS bản sao backend" >&2
        exit 1
    fi
    echo "OK:  Nginx chia tải cho đủ $REPLICAS bản sao backend"
fi

echo "Tất cả kiểm tra đều đạt."
