'use strict';

// Kiểm thử API AuraMall với PostgreSQL thật: đăng ký/đăng nhập, phân quyền, sản phẩm, đặt hàng.
//
// Bộ test XÓA SẠCH CSDL trỏ tới bởi TEST_DATABASE_URL rồi nạp lại schema.sql + seed.sql,
// nên chỉ chấp nhận CSDL có chữ "test" trong tên. Chạy trên máy:
//   npm run test:db     (tạo PostgreSQL tạm trong Docker ở cổng 55432)
//   npm test
//   npm run test:db:stop

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || 'postgres://ecommerce_user:ecommerce_secret@127.0.0.1:55432/ecommerce_test';
const dbName = decodeURIComponent(new URL(TEST_DATABASE_URL).pathname.slice(1));
if (!/test/i.test(dbName)) {
  throw new Error(
    `TEST_DATABASE_URL phải trỏ tới CSDL có chữ "test" trong tên (đang là "${dbName}") vì bộ test xóa sạch dữ liệu.`
  );
}

// Cấu hình cho server.js trước khi nạp: CSDL test, khóa JWT ngẫu nhiên, tắt gửi email và đăng nhập Google
const JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = JWT_SECRET;
for (const key of [
  'POSTGRES_URL',
  'SERVE_FRONTEND',
  'GOOGLE_CLIENT_ID',
  'SMTP_HOST',
  'BREVO_API_KEY',
  'GMAIL_CLIENT_ID',
  'GMAIL_CLIENT_SECRET',
  'GMAIL_REFRESH_TOKEN',
]) {
  delete process.env[key];
}

const DATABASE_DIR = path.join(__dirname, '..', '..', 'database');
const SEED_PASSWORD = 'Password123'; // mật khẩu 3 tài khoản mẫu trong seed.sql

let app;
let server;
let baseUrl;

// PostgreSQL vừa bật trong Docker cần vài giây mới nhận kết nối: thử lại tối đa 30 giây
async function connectWithRetry() {
  for (let attempt = 1; ; attempt++) {
    const client = new Client({ connectionString: TEST_DATABASE_URL });
    try {
      await client.connect();
      return client;
    } catch (err) {
      await client.end().catch(() => {});
      if (attempt >= 30) throw new Error(`Không kết nối được CSDL test ${dbName}: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function resetDatabase() {
  const client = await connectWithRetry();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    for (const file of ['schema.sql', 'seed.sql']) {
      await client.query(fs.readFileSync(path.join(DATABASE_DIR, file), 'utf8'));
    }
  } finally {
    await client.end();
  }
}

async function api(method, url, { token, body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(baseUrl + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, body: data };
}

// So mã HTTP, in kèm nội dung phản hồi khi sai để dễ tìm lỗi trên log CI
function expectStatus(res, status) {
  assert.equal(res.status, status, `Mong đợi HTTP ${status}, nhận ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

async function login(username, password = SEED_PASSWORD) {
  const body = expectStatus(await api('POST', '/api/auth/login', { body: { login: username, password } }), 200);
  return { token: body.token, id: body.user.id, role: body.user.role };
}

async function register(username, role = 'user') {
  const suffix = crypto.randomInt(10_000_000, 99_999_999);
  const body = expectStatus(
    await api('POST', '/api/auth/register', {
      body: { username, email: `${username}@test.local`, phone: `09${suffix}`, password: 'Secret123', role },
    }),
    201
  );
  return { token: body.token, id: body.user.id, role: body.user.role };
}

// Ký token theo đúng định dạng của server.js để thử token giả và token hết hạn
function signToken(payload, secret) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}`;
  return `${unsigned}.${crypto.createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

async function createProduct(token, overrides = {}) {
  const body = expectStatus(
    await api('POST', '/api/products', {
      token,
      body: { name: 'Sản phẩm kiểm thử', categoryId: 1, price: 150000, stock: 10, ...overrides },
    }),
    201
  );
  return body.data;
}

async function getProduct(id) {
  return expectStatus(await api('GET', `/api/products/${id}`), 200).data;
}

before(async () => {
  await resetDatabase();
  app = require('../server');
  await app.autoMigrateDatabase();
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  if (app) await app.pool.end();
});

describe('Hệ thống', () => {
  it('GET /health báo backend và CSDL đang chạy', async () => {
    const body = expectStatus(await api('GET', '/health'), 200);
    assert.equal(body.status, 'UP');
    assert.equal(body.database, 'CONNECTED');
  });

  it('đường dẫn không tồn tại trả 404 dạng JSON', async () => {
    const body = expectStatus(await api('GET', '/api/khong-ton-tai'), 404);
    assert.equal(body.status, 'fail');
  });
});

describe('Cấu hình JWT_SECRET', () => {
  // Nạp server.js trong tiến trình riêng với NODE_ENV=production giống khi chạy bằng Docker
  function loadInProduction(extraEnv) {
    const env = { ...process.env, NODE_ENV: 'production', ...extraEnv };
    if (!('JWT_SECRET' in extraEnv)) delete env.JWT_SECRET;
    return spawnSync(process.execPath, ['-e', "require('./server')"], {
      cwd: path.join(__dirname, '..'),
      env,
      encoding: 'utf8',
    });
  }

  it('chạy thật mà thiếu khóa hoặc dùng khóa cũ đã lộ thì dừng ngay', () => {
    for (const extraEnv of [{}, { JWT_SECRET: 'auramall_jwt_secret_ecommerce_2026' }]) {
      const result = loadInProduction(extraEnv);
      assert.notEqual(result.status, 0, 'backend không được khởi động');
      assert.match(result.stderr, /JWT_SECRET/);
    }
  });

  it('chạy thật với khóa hợp lệ thì khởi động bình thường', () => {
    const result = loadInProduction({ JWT_SECRET: crypto.randomBytes(32).toString('hex') });
    assert.equal(result.status, 0, result.stderr);
  });
});

describe('Xác thực', () => {
  it('đăng ký người mua trả token dùng được ngay', async () => {
    const buyer = await register('ci_buyer');
    assert.equal(buyer.role, 'user');
    const me = expectStatus(await api('GET', '/api/auth/me', { token: buyer.token }), 200);
    assert.equal(me.data.username, 'ci_buyer');
    assert.equal(me.data.has_password, true);
  });

  it('không tự đăng ký được quyền admin', async () => {
    const res = await api('POST', '/api/auth/register', {
      body: { username: 'ci_hacker', email: 'hacker@test.local', phone: '0911111111', password: 'Secret123', role: 'admin' },
    });
    expectStatus(res, 400);
  });

  it('từ chối mật khẩu yếu và tên đăng nhập trùng', async () => {
    const weak = await api('POST', '/api/auth/register', {
      body: { username: 'ci_weak', email: 'weak@test.local', phone: '0922222222', password: 'password' },
    });
    expectStatus(weak, 400);

    const duplicate = await api('POST', '/api/auth/register', {
      body: { username: 'auramall_user', email: 'other@test.local', phone: '0933333333', password: 'Secret123' },
    });
    expectStatus(duplicate, 400);
  });

  it('đăng nhập bằng tên, email hoặc số điện thoại của tài khoản mẫu', async () => {
    for (const value of ['auramall_user', 'user@auramall.vn', '0969795794']) {
      const body = expectStatus(await api('POST', '/api/auth/login', { body: { login: value, password: SEED_PASSWORD } }), 200);
      assert.equal(body.user.username, 'auramall_user');
    }
  });

  it('sai mật khẩu trả 401', async () => {
    expectStatus(await api('POST', '/api/auth/login', { body: { login: 'auramall_user', password: 'SaiMatKhau1' } }), 401);
  });

  it('chặn token thiếu, ký sai khóa hoặc đã hết hạn', async () => {
    const now = Math.floor(Date.now() / 1000);
    expectStatus(await api('GET', '/api/auth/me'), 401);

    const forged = signToken({ userId: 3, username: 'auramall_admin', exp: now + 3600 }, 'khoa-sai');
    expectStatus(await api('GET', '/api/auth/me', { token: forged }), 401);

    const expired = signToken({ userId: 1, username: 'auramall_user', exp: now - 60 }, JWT_SECRET);
    expectStatus(await api('GET', '/api/auth/me', { token: expired }), 401);
  });
});

describe('Phân quyền', () => {
  it('khách và người mua không đăng bán được, người bán thì được', async () => {
    const product = { name: 'Bàn phím', categoryId: 1, price: 100000, stock: 1 };
    expectStatus(await api('POST', '/api/products', { body: product }), 401);

    const buyer = await login('auramall_user');
    expectStatus(await api('POST', '/api/products', { token: buyer.token, body: product }), 403);

    const seller = await login('auramall_seller');
    const created = await createProduct(seller.token, product);
    assert.equal(created.seller_username, 'auramall_seller');
  });

  it('người bán không sửa, không xóa được sản phẩm của người bán khác', async () => {
    const owner = await login('auramall_seller');
    const product = await createProduct(owner.token, { name: 'Tai nghe của người bán A' });
    const other = await register('ci_other_seller', 'seller');

    const update = { name: 'Bị sửa trộm', categoryId: 1, price: 1000, stock: 0 };
    expectStatus(await api('PUT', `/api/products/${product.id}`, { token: other.token, body: update }), 403);
    expectStatus(await api('DELETE', `/api/products/${product.id}`, { token: other.token }), 403);
    assert.equal((await getProduct(product.id)).name, 'Tai nghe của người bán A');

    const admin = await login('auramall_admin');
    expectStatus(await api('DELETE', `/api/products/${product.id}`, { token: admin.token }), 200);
    expectStatus(await api('GET', `/api/products/${product.id}`), 404);
  });

  it('chỉ admin xem được thống kê quản trị', async () => {
    expectStatus(await api('GET', '/api/admin/stats'), 401);
    const seller = await login('auramall_seller');
    expectStatus(await api('GET', '/api/admin/stats', { token: seller.token }), 403);
    const admin = await login('auramall_admin');
    expectStatus(await api('GET', '/api/admin/stats', { token: admin.token }), 200);
  });

  it('admin đổi quyền có hiệu lực ngay với token cũ', async () => {
    const admin = await login('auramall_admin');
    const member = await register('ci_promoted');
    const product = { name: 'Chuột không dây', categoryId: 1, price: 200000, stock: 3 };
    expectStatus(await api('POST', '/api/products', { token: member.token, body: product }), 403);

    expectStatus(await api('PATCH', `/api/admin/users/${member.id}/role`, { token: admin.token, body: { role: 'seller' } }), 200);
    await createProduct(member.token, product);
  });

  it('admin không tự đổi quyền của chính mình', async () => {
    const admin = await login('auramall_admin');
    const res = await api('PATCH', `/api/admin/users/${admin.id}/role`, { token: admin.token, body: { role: 'user' } });
    expectStatus(res, 400);
  });
});

describe('Sản phẩm', () => {
  it('tìm kiếm, lọc theo giá và sắp xếp đúng thứ tự', async () => {
    const seller = await login('auramall_seller');
    for (const price of [150000, 90000, 300000]) {
      await createProduct(seller.token, { name: `Loa CIFILTER ${price}`, price });
    }

    const asc = expectStatus(await api('GET', '/api/products?q=CIFILTER&sort=price_asc'), 200);
    assert.deepEqual(asc.data.map((p) => p.price), [90000, 150000, 300000]);
    assert.equal(asc.pagination.totalItems, 3);

    const ranged = expectStatus(await api('GET', '/api/products?q=CIFILTER&minPrice=100000&maxPrice=200000'), 200);
    assert.deepEqual(ranged.data.map((p) => p.price), [150000]);
  });

  it('phân trang đúng và chặn tham số ngoài giới hạn', async () => {
    const page = expectStatus(await api('GET', '/api/products?limit=2&page=1'), 200);
    assert.equal(page.data.length, 2);
    assert.equal(page.pagination.totalPages, Math.ceil(page.pagination.totalItems / 2));

    expectStatus(await api('GET', '/api/products?limit=101'), 400);
    expectStatus(await api('GET', '/api/products?page=0'), 400);
    expectStatus(await api('GET', '/api/products/abc'), 400);
    expectStatus(await api('GET', '/api/products/999999'), 404);
  });

  it('kiểm tra dữ liệu khi đăng bán', async () => {
    const seller = await login('auramall_seller');
    const bad = [
      { name: 'ab', categoryId: 1, price: 100000, stock: 1 }, // tên quá ngắn
      { name: 'Giá quá thấp', categoryId: 1, price: 999, stock: 1 },
      { name: 'Danh mục sai', categoryId: 9999, price: 100000, stock: 1 },
      { name: 'Ảnh độc hại', categoryId: 1, price: 100000, stock: 1, imageUrl: 'javascript:alert(1)' },
      { name: 'Giá gốc thấp hơn', categoryId: 1, price: 100000, originalPrice: 50000, stock: 1 },
    ];
    for (const body of bad) {
      expectStatus(await api('POST', '/api/products', { token: seller.token, body }), 400);
    }
  });
});

describe('Đặt hàng', () => {
  it('đặt hàng trừ kho, tính phí vận chuyển và tổng tiền', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token, { price: 150000, stock: 10 });

    const order = expectStatus(
      await api('POST', '/api/orders', { token: buyer.token, body: { items: [{ productId: product.id, quantity: 2 }] } }),
      201
    );
    assert.equal(order.totalPrice, 300000);
    assert.equal(order.shippingFee, 30000); // dưới 500.000đ phải trả phí vận chuyển
    assert.equal(order.finalTotal, 330000);

    const after = await getProduct(product.id);
    assert.equal(after.stock, 8);
    assert.equal(after.sold_count, 2);

    const mine = expectStatus(await api('GET', '/api/orders', { token: buyer.token }), 200);
    assert.ok(mine.data.some((o) => o.id === order.orderId));
  });

  it('miễn phí vận chuyển cho đơn từ 500.000đ', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token, { price: 250000, stock: 5 });
    const order = expectStatus(
      await api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id, quantity: 2 } }),
      201
    );
    assert.equal(order.shippingFee, 0);
    assert.equal(order.finalTotal, 500000);
  });

  it('hết hàng thì trả 409 và không trừ kho', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token, { stock: 1 });
    expectStatus(await api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id, quantity: 2 } }), 409);
    assert.equal((await getProduct(product.id)).stock, 1);
  });

  it('đơn nhiều sản phẩm lỗi giữa chừng thì hoàn tác toàn bộ (transaction)', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const plenty = await createProduct(seller.token, { name: 'Còn nhiều hàng', stock: 5 });
    const scarce = await createProduct(seller.token, { name: 'Sắp hết hàng', stock: 1 });

    const res = await api('POST', '/api/orders', {
      token: buyer.token,
      body: {
        items: [
          { productId: plenty.id, quantity: 2 }, // trừ kho thành công trước
          { productId: scarce.id, quantity: 3 }, // rồi mới thất bại
        ],
      },
    });
    expectStatus(res, 409);
    assert.equal((await getProduct(plenty.id)).stock, 5, 'sản phẩm đầu phải được hoàn lại tồn kho');
    assert.equal((await getProduct(scarce.id)).stock, 1);
  });

  it('20 đơn đặt cùng lúc cho 5 sản phẩm: bán đúng 5, kho không âm', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token, { name: 'Flash sale giới hạn', stock: 5 });

    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id, quantity: 1 } })
      )
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 201).length, 5, `Kết quả: ${statuses.join(',')}`);
    assert.equal(statuses.filter((s) => s === 409).length, 15, `Kết quả: ${statuses.join(',')}`);

    const after = await getProduct(product.id);
    assert.equal(after.stock, 0);
    assert.equal(after.sold_count, 5);
  });

  it('người bán và admin không đặt hàng được', async () => {
    const seller = await login('auramall_seller');
    const admin = await login('auramall_admin');
    const product = await createProduct(seller.token);
    for (const account of [seller, admin]) {
      expectStatus(await api('POST', '/api/orders', { token: account.token, body: { productId: product.id } }), 403);
    }
  });

  it('chỉ chủ đơn và admin xem được chi tiết đơn', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const admin = await login('auramall_admin');
    const stranger = await register('ci_stranger');
    const product = await createProduct(seller.token);
    const order = expectStatus(await api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id } }), 201);

    expectStatus(await api('GET', `/api/orders/${order.orderId}`, { token: buyer.token }), 200);
    expectStatus(await api('GET', `/api/orders/${order.orderId}`, { token: admin.token }), 200);
    expectStatus(await api('GET', `/api/orders/${order.orderId}`, { token: stranger.token }), 403);
    expectStatus(await api('GET', `/api/orders/${order.orderId}`), 401);
  });

  it('admin hủy đơn thì hoàn kho, đơn đã hủy không mở lại được', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const admin = await login('auramall_admin');
    const product = await createProduct(seller.token, { stock: 10 });
    const order = expectStatus(
      await api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id, quantity: 3 } }),
      201
    );
    assert.equal((await getProduct(product.id)).stock, 7);

    const url = `/api/admin/orders/${order.orderId}/status`;
    expectStatus(await api('PATCH', url, { token: buyer.token, body: { status: 'CANCELLED' } }), 403);
    expectStatus(await api('PATCH', url, { token: admin.token, body: { status: 'CANCELLED' } }), 200);
    const restored = await getProduct(product.id);
    assert.equal(restored.stock, 10);
    assert.equal(restored.sold_count, 0);

    expectStatus(await api('PATCH', url, { token: admin.token, body: { status: 'CONFIRMED' } }), 409);
  });

  it('không xóa được sản phẩm đã có đơn hàng', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token);
    expectStatus(await api('POST', '/api/orders', { token: buyer.token, body: { productId: product.id } }), 201);
    expectStatus(await api('DELETE', `/api/products/${product.id}`, { token: seller.token }), 409);
  });
});
