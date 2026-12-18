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

// Cấu hình cho server.js trước khi nạp: CSDL test, khóa JWT ngẫu nhiên, tắt gửi email, đăng nhập Google bằng khóa giả
const JWT_SECRET = crypto.randomBytes(32).toString('hex');
const GOOGLE_CLIENT_ID = 'test.apps.googleusercontent.com';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = TEST_DATABASE_URL;
process.env.JWT_SECRET = JWT_SECRET;
for (const key of [
  'POSTGRES_URL',
  'SERVE_FRONTEND',
  'SMTP_HOST',
  'BREVO_API_KEY',
  'GMAIL_CLIENT_ID',
  'GMAIL_CLIENT_SECRET',
  'GMAIL_REFRESH_TOKEN',
]) {
  delete process.env[key];
}
process.env.GOOGLE_CLIENT_ID = GOOGLE_CLIENT_ID;

// Đóng vai Google: server.js tải khóa công khai của Google thì trả khóa do bộ test tạo, các địa chỉ khác gọi bình thường
const googleKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const realFetch = globalThis.fetch;
globalThis.fetch = (url, options) =>
  String(url) === 'https://www.googleapis.com/oauth2/v3/certs'
    ? Promise.resolve(Response.json({ keys: [{ ...googleKeys.publicKey.export({ format: 'jwk' }), kid: 'ci' }] }))
    : realFetch(url, options);

// ID token giống token nút "Sign in with Google" trả về
function googleCredential(claims, privateKey = googleKeys.privateKey) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  const payload = {
    iss: 'https://accounts.google.com',
    aud: GOOGLE_CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
    email_verified: true,
    ...claims,
  };
  const unsigned = `${encode({ alg: 'RS256', kid: 'ci' })}.${encode(payload)}`;
  return `${unsigned}.${crypto.sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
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

  it('GET /healthz chỉ báo tiến trình còn sống, dùng cho health check của Render', async () => {
    assert.deepEqual(expectStatus(await api('GET', '/healthz'), 200), { status: 'UP' });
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

  it('email viết hoa vẫn đăng nhập được, mật khẩu không phải chuỗi trả 400', async () => {
    const body = expectStatus(
      await api('POST', '/api/auth/login', { body: { login: 'User@AuraMall.vn', password: SEED_PASSWORD } }),
      200
    );
    assert.equal(body.user.username, 'auramall_user');
    expectStatus(await api('POST', '/api/auth/login', { body: { login: 'auramall_user', password: 12345678 } }), 400);
  });

  it('hai tài khoản chung số điện thoại: mật khẩu của ai thì vào tài khoản người đó', async () => {
    for (const n of [1, 2]) {
      const body = { username: `ci_phone_${n}`, email: `phone${n}@test.local`, phone: '0955000111', password: `MatKhau${n}` };
      expectStatus(await api('POST', '/api/auth/register', { body }), 201);
    }
    for (const n of [1, 2]) {
      const body = { login: '0955000111', password: `MatKhau${n}` };
      assert.equal(expectStatus(await api('POST', '/api/auth/login', { body }), 200).user.username, `ci_phone_${n}`);
    }
  });

  it('đăng ký trùng cùng lúc: một thành công, còn lại báo trùng (400)', async () => {
    const body = { username: 'ci_race', email: 'race@test.local', phone: '0944444444', password: 'Secret123' };
    const results = await Promise.all(Array.from({ length: 5 }, () => api('POST', '/api/auth/register', { body })));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 400, 400, 400, 400]);
  });

  it('đổi mật khẩu thì phiên cũ ở thiết bị khác hết hiệu lực, thiết bị đang dùng nhận token mới', async () => {
    const user = await register('ci_change_pw');
    const now = Math.floor(Date.now() / 1000);
    const otherDevice = signToken({ userId: user.id, username: 'ci_change_pw', iat: now - 60, exp: now + 3600 }, JWT_SECRET);
    expectStatus(await api('GET', '/api/auth/me', { token: otherDevice }), 200);

    const changed = expectStatus(
      await api('PUT', '/api/auth/password', {
        token: user.token,
        body: { currentPassword: 'Secret123', newPassword: 'Secret456', confirmPassword: 'Secret456' },
      }),
      200
    );
    expectStatus(await api('GET', '/api/auth/me', { token: otherDevice }), 401);
    expectStatus(await api('GET', '/api/orders', { token: otherDevice }), 401);
    expectStatus(await api('GET', '/api/auth/me', { token: changed.token }), 200);
  });

  it('đặt lại mật khẩu bằng liên kết trong email cũng làm phiên cũ hết hiệu lực', async () => {
    const user = await register('ci_reset_pw');
    const now = Math.floor(Date.now() / 1000);
    const stolen = signToken({ userId: user.id, username: 'ci_reset_pw', iat: now - 60, exp: now + 3600 }, JWT_SECRET);
    const token = crypto.randomBytes(32).toString('base64url');
    await app.pool.query(`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1, $2, NOW() + INTERVAL '5 minutes')`, [
      user.id,
      crypto.createHash('sha256').update(token).digest('hex'),
    ]);
    const body = { token, newPassword: 'Secret789', confirmPassword: 'Secret789' };
    const reset = expectStatus(await api('POST', '/api/auth/reset-password', { body }), 200);
    expectStatus(await api('GET', '/api/auth/me', { token: stolen }), 401);
    expectStatus(await api('GET', '/api/auth/me', { token: reset.token }), 200);
    expectStatus(await api('POST', '/api/auth/reset-password', { body }), 400); // liên kết chỉ dùng một lần
  });
});

describe('Đăng nhập Google', () => {
  const google = (claims, key) => api('POST', '/api/auth/google', { body: { credential: googleCredential(claims, key) } });

  it('email chưa có thì tạo tài khoản, lần sau vào đúng tài khoản đó', async () => {
    const claims = { sub: 'g-new', email: 'google.moi@test.local' };
    const created = expectStatus(await google(claims), 201);
    const again = expectStatus(await google(claims), 200);
    assert.equal(again.user.id, created.user.id);
    assert.equal(again.user.password_hash, undefined);
  });

  it('liên kết vào tài khoản có sẵn: mật khẩu và phiên của người đăng ký trước hết hiệu lực', async () => {
    // Người lạ đăng ký trước bằng email của người khác (lúc đăng ký không xác minh email)
    const stranger = await register('ci_hijack');
    const now = Math.floor(Date.now() / 1000);
    const oldSession = signToken({ userId: stranger.id, username: 'ci_hijack', iat: now - 60, exp: now + 3600 }, JWT_SECRET);
    expectStatus(await api('GET', '/api/auth/me', { token: oldSession }), 200);

    const claims = { sub: 'g-owner', email: 'ci_hijack@test.local' };
    const owner = expectStatus(await google(claims), 200);
    assert.equal(owner.user.id, stranger.id);
    assert.match(owner.message, /Mật khẩu cũ không còn dùng được/);
    expectStatus(await api('POST', '/api/auth/login', { body: { login: 'ci_hijack', password: 'Secret123' } }), 401);
    expectStatus(await api('GET', '/api/auth/me', { token: oldSession }), 401);

    // Chủ email dùng bình thường, đặt mật khẩu mới thì lần đăng nhập Google sau không xóa mật khẩu đó
    const body = { newPassword: 'Secret456', confirmPassword: 'Secret456' };
    expectStatus(await api('PUT', '/api/auth/password', { token: owner.token, body }), 200);
    assert.equal(expectStatus(await google(claims), 200).message, 'Đăng nhập thành công!');
    expectStatus(await api('POST', '/api/auth/login', { body: { login: 'ci_hijack', password: 'Secret456' } }), 200);
  });

  it('từ chối token ký sai khóa, sai ứng dụng, hết hạn hoặc email chưa xác minh', async () => {
    const claims = { sub: 'g-bad', email: 'google.xau@test.local' };
    const otherKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    expectStatus(await google(claims, otherKey), 401);
    expectStatus(await google({ ...claims, aud: 'ung-dung-khac' }), 401);
    expectStatus(await google({ ...claims, exp: 1 }), 401);
    expectStatus(await google({ ...claims, email_verified: false }), 400);
    expectStatus(await google({ sub: 'g-khac', email: 'ci_hijack@test.local' }), 409); // email đã liên kết Google khác
  });
});

describe('Hồ sơ và sổ địa chỉ', () => {
  it('cập nhật hồ sơ: ngày sinh không lệch ngày, email của người khác bị từ chối', async () => {
    const { token } = await register('ci_profile');
    const put = (body) => api('PUT', '/api/user/profile', { token, body });
    const saved = expectStatus(await put({ birthday: '1998-05-15', gender: 'nu' }), 200);
    assert.equal(saved.data.birthday, '1998-05-15');
    assert.equal(saved.data.gender, 'nu');

    const bad = [
      { email: 'admin@auramall.vn' }, // đã có tài khoản khác dùng
      { email: `${'a'.repeat(120)}@test.local` },
      { birthday: '2024-02-31' },
      { birthday: '2999-01-01' },
      { avatarUrl: 'javascript:alert(1)' },
    ];
    for (const body of bad) expectStatus(await put(body), 400);
  });

  it('ảnh đại diện: nhận ảnh PNG thật, từ chối file khác đổi tên thành ảnh', async () => {
    const { token } = await register('ci_avatar');
    const send = (data) =>
      api('POST', '/api/user/avatar', { token, body: { imageBase64: `data:image/png;base64,${data.toString('base64')}` } });
    expectStatus(await send(Buffer.from('<script>alert(1)</script>')), 400);
    expectStatus(await send(Buffer.alloc(0)), 400);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const saved = expectStatus(await send(png), 200);
    assert.equal(saved.avatarUrl, `data:image/png;base64,${png.toString('base64')}`);
  });

  it('sổ địa chỉ luôn có đúng một địa chỉ mặc định', async () => {
    const { token } = await register('ci_address');
    const address = { recipientName: 'Người nhận', phone: '0911222333', detailAddress: 'Hà Nội' };
    const first = expectStatus(await api('POST', '/api/user/addresses', { token, body: address }), 201).data;
    const second = expectStatus(await api('POST', '/api/user/addresses', { token, body: address }), 201).data;
    const defaults = async () =>
      expectStatus(await api('GET', '/api/user/addresses', { token }), 200)
        .data.filter((a) => a.is_default)
        .map((a) => a.id);
    assert.deepEqual(await defaults(), [first.id]);

    const url = (id) => `/api/user/addresses/${id}`;
    expectStatus(await api('PUT', url(first.id), { token, body: { ...address, isDefault: false } }), 200);
    assert.deepEqual(await defaults(), [first.id], 'bỏ chọn mặc định không được làm mất địa chỉ mặc định');
    expectStatus(await api('PUT', url(second.id), { token, body: { ...address, isDefault: true } }), 200);
    assert.deepEqual(await defaults(), [second.id]);

    expectStatus(await api('PUT', url(first.id), { token, body: { ...address, phone: 'abc' } }), 400);
    expectStatus(await api('POST', '/api/user/addresses', { token, body: { ...address, recipientName: 'A'.repeat(101) } }), 400);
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

  it('tìm kiếm coi "%" và "_" là ký tự thường, từ khóa không hợp lệ trả 400', async () => {
    const seller = await login('auramall_seller');
    await createProduct(seller.token, { name: 'Áo CI_LIKE 100% cotton' });
    await createProduct(seller.token, { name: 'Áo CIXLIKE 100 cotton' });
    const names = async (q) =>
      expectStatus(await api('GET', `/api/products?q=${encodeURIComponent(q)}`), 200).data.map((p) => p.name);
    assert.deepEqual(await names('CI_LIKE'), ['Áo CI_LIKE 100% cotton']);
    assert.deepEqual(await names('LIKE 100%'), ['Áo CI_LIKE 100% cotton']);
    expectStatus(await api('GET', '/api/products?q=a%00b'), 400);
    expectStatus(await api('GET', '/api/products?category=99999999999'), 400);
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

  it('ngày có rất nhiều đơn vẫn đặt được hàng, mã đơn không trùng', async () => {
    const seller = await login('auramall_seller');
    const product = await createProduct(seller.token, { stock: 100 });
    const order = () => api('POST', '/api/orders', { body: { productId: product.id } });
    const { orderCode } = expectStatus(await order(), 201);
    assert.match(orderCode, /^AUR-\d{8}-[0-9A-F]{10}$/);

    // Dùng hết 65.536 mã dạng cũ (4 ký tự) của hôm nay: bản cũ sẽ lỗi 500 ở mọi đơn sau đó
    await app.pool.query(
      `INSERT INTO orders (order_code, product_id, quantity, total_price)
       SELECT $1 || upper(lpad(to_hex(n), 4, '0')), $2, 1, 1000 FROM generate_series(0, 65535) n`,
      [orderCode.slice(0, 13), product.id]
    );
    const results = await Promise.all(Array.from({ length: 20 }, order));
    results.forEach((res) => expectStatus(res, 201));
    await app.pool.query('DELETE FROM orders WHERE product_id = $1 AND total_price = 1000', [product.id]);
  });

  it('token hết hạn thì báo đăng nhập lại, không ghi thành đơn của khách vãng lai', async () => {
    const seller = await login('auramall_seller');
    const product = await createProduct(seller.token);
    const expired = signToken({ userId: 1, username: 'auramall_user', exp: Math.floor(Date.now() / 1000) - 60 }, JWT_SECRET);
    expectStatus(await api('POST', '/api/orders', { token: expired, body: { productId: product.id } }), 401);
    assert.equal((await getProduct(product.id)).stock, 10);
  });

  it('thông tin đơn không hợp lệ trả 400 và không trừ kho', async () => {
    const seller = await login('auramall_seller');
    const buyer = await login('auramall_user');
    const product = await createProduct(seller.token, { price: 9_999_999_999 });
    const bad = [
      { items: [null] },
      { items: Array.from({ length: 101 }, () => ({ productId: product.id })) },
      { productId: product.id, recipientName: 'A'.repeat(101) },
      { productId: product.id, recipientPhone: 'abc' },
      { productId: product.id, shippingAddress: { city: 'Hà Nội' } },
      { productId: product.id, quantity: 2 }, // tổng tiền vượt giới hạn NUMERIC(12, 2)
    ];
    for (const body of bad) expectStatus(await api('POST', '/api/orders', { token: buyer.token, body }), 400);
    assert.equal((await getProduct(product.id)).stock, 10);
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

// Để cuối file: nhóm này xóa tài khoản quản trị mẫu
describe('Khởi động lại backend', () => {
  it('không ghi đè sản phẩm mẫu đã sửa, không tạo lại tài khoản quản trị mẫu đã xóa', async () => {
    const { pool } = app;
    await pool.query(`UPDATE products SET description = 'Mô tả mới', sold_count = 7 WHERE id = 1`);
    await pool.query('UPDATE products SET image_url = NULL WHERE id > 1'); // sàn còn dưới 20 sản phẩm có ảnh
    await register('ci_new_admin');
    await pool.query(`UPDATE users SET role = 'admin' WHERE username = 'ci_new_admin'`);
    await pool.query(`DELETE FROM users WHERE username = 'auramall_admin'`);

    await app.autoMigrateDatabase();

    const product = await getProduct(1);
    assert.equal(product.description, 'Mô tả mới');
    assert.equal(product.sold_count, 7);
    const admins = await pool.query(`SELECT username FROM users WHERE role = 'admin'`);
    assert.deepEqual(admins.rows, [{ username: 'ci_new_admin' }]);
  });
});
