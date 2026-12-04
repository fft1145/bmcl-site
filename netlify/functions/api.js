const { getStore } = require('@netlify/blobs');
const crypto = require('node:crypto');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
};

const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL = 7 * 24 * 3600; // 7 天

function json(data, status = 200) {
  return { statusCode: status, headers: CORS_HEADERS, body: JSON.stringify(data) };
}

function error(message, status = 400) {
  return json({ success: false, message }, status);
}

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  return { salt, hash, iterations: PBKDF2_ITERATIONS };
}

function verifyPassword(password, record) {
  if (!record || !record.salt || !record.hash) return false;
  const hash = crypto.pbkdf2Sync(String(password), record.salt, record.iterations || PBKDF2_ITERATIONS, 32, 'sha256').toString('hex');
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(record.hash));
}

function createToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + SESSION_TTL * 1000 })).toString('base64url');
  const secret = process.env.SESSION_SECRET || 'bmcl-dev-secret';
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function verifyToken(token) {
  try {
    const [body, signature] = String(token || '').split('.');
    if (!body || !signature) return null;
    const secret = process.env.SESSION_SECRET || 'bmcl-dev-secret';
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function bearer(event) {
  const auth = event.headers.authorization || event.headers.Authorization || '';
  return auth.replace(/^Bearer\s+/i, '').trim();
}

async function getUser(store, username) {
  const key = `user:${String(username).toLowerCase()}`;
  return await store.get(key, { type: 'json' });
}

async function saveUser(store, user) {
  const key = `user:${user.username.toLowerCase()}`;
  await store.set(key, JSON.stringify(user));
  return user;
}

async function listUsers(store) {
  const { blobs } = await store.list({ prefix: 'user:' });
  const users = [];
  for (const blob of blobs) {
    const data = await store.get(blob.key, { type: 'json' });
    if (data) users.push(data);
  }
  return users;
}

function publicUser(user) {
  if (!user) return null;
  return {
    username: user.username,
    premium: Boolean(user.premium),
    premiumUntil: user.premiumUntil || null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt
  };
}

async function handleRegister(event, store) {
  const { username, password } = JSON.parse(event.body || '{}');
  const name = String(username || '').trim();
  if (!name || name.length < 2 || name.length > 24) return error('用户名需为 2 到 24 位');
  if (!/^[a-zA-Z0-9_\-]+$/.test(name)) return error('用户名只能包含字母、数字、下划线和短横线');
  if (!password || String(password).length < 6) return error('密码至少 6 位');

  const existing = await getUser(store, name);
  if (existing) return error('用户名已被注册', 409);

  const { salt, hash, iterations } = hashPassword(password);
  const user = {
    username: name,
    salt,
    hash,
    iterations,
    premium: false,
    premiumUntil: null,
    createdAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString()
  };
  await saveUser(store, user);
  const token = createToken({ sub: name, role: 'user' });
  return json({ success: true, token, user: publicUser(user) });
}

async function handleLogin(event, store) {
  const { username, password } = JSON.parse(event.body || '{}');
  const name = String(username || '').trim();
  if (!name || !password) return error('请输入用户名和密码');

  const user = await getUser(store, name);
  if (!user || !verifyPassword(password, user)) return error('用户名或密码错误', 401);

  user.lastLoginAt = new Date().toISOString();
  await saveUser(store, user);
  const token = createToken({ sub: user.username, role: 'user' });
  return json({ success: true, token, user: publicUser(user) });
}

async function handleProfile(event, store) {
  const session = verifyToken(bearer(event));
  if (!session || session.role !== 'user') return error('登录已失效，请重新登录', 401);
  const user = await getUser(store, session.sub);
  if (!user) return error('账号不存在', 404);
  return json({ success: true, user: publicUser(user) });
}

async function handlePaymentSubmit(event, store) {
  const session = verifyToken(bearer(event));
  if (!session || session.role !== 'user') return error('请先登录启动器账号', 401);

  const { orderId, amount, note, contact } = JSON.parse(event.body || '{}');
  const order = String(orderId || '').trim();
  if (!order) return error('请填写爱发电订单号或支付凭证号');

  const payment = {
    id: `pay_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    username: session.sub,
    orderId: order,
    amount: Number(amount) || 5,
    note: String(note || '').trim().slice(0, 500),
    contact: String(contact || '').trim().slice(0, 100),
    status: 'pending',
    createdAt: new Date().toISOString()
  };
  await store.set(`payment:${payment.id}`, JSON.stringify(payment));
  return json({ success: true, message: '单据已提交，请等待管理员审核', payment });
}

async function requireAdmin(event) {
  const token = bearer(event);
  const adminToken = process.env.ADMIN_TOKEN || '';
  if (!adminToken || token !== adminToken) return null;
  return { role: 'admin' };
}

async function handleAdminPayments(event, store) {
  const admin = await requireAdmin(event);
  if (!admin) return error('管理员令牌无效', 401);

  const { blobs } = await store.list({ prefix: 'payment:' });
  const payments = [];
  for (const blob of blobs) {
    const data = await store.get(blob.key, { type: 'json' });
    if (data) payments.push(data);
  }
  payments.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return json({ success: true, payments });
}

async function handleAdminApprove(event, store) {
  const admin = await requireAdmin(event);
  if (!admin) return error('管理员令牌无效', 401);

  const { paymentId, approve, days } = JSON.parse(event.body || '{}');
  if (!paymentId) return error('缺少 paymentId');
  const payment = await store.get(`payment:${paymentId}`, { type: 'json' });
  if (!payment) return error('单据不存在', 404);

  const user = await getUser(store, payment.username);
  if (!user) return error('用户不存在', 404);

  if (approve) {
    const durationDays = Number(days) || 365;
    user.premium = true;
    user.premiumUntil = new Date(Date.now() + durationDays * 24 * 3600 * 1000).toISOString();
    await saveUser(store, user);
    payment.status = 'approved';
  } else {
    payment.status = 'rejected';
  }
  payment.reviewedAt = new Date().toISOString();
  await store.set(`payment:${paymentId}`, JSON.stringify(payment));

  return json({ success: true, payment, user: publicUser(user) });
}

async function handleServersRecommend() {
  // 对接我的世界服务器网（mcserver.cn）推荐列表
  // 该站点无公开 JSON API，这里通过解析其公开页面提取服务器信息
  const url = 'https://www.mcserver.cn/';
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        Referer: 'https://www.mcserver.cn/'
      }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();

    const servers = [];
    // 匹配服务器卡片：名称、IP、在线人数（根据页面结构动态提取）
    const cardRegex = /<div[^>]*class="[^"]*server-card[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
    const cards = html.match(cardRegex) || [];

    // 如果页面结构不是 server-card，尝试通用匹配
    if (!cards.length) {
      const ipRegex = /(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?/g;
      const nameRegex = /<h[34][^>]*>([^<]{2,60})<\/h[34]>/g;
      const ips = html.match(ipRegex) || [];
      let match;
      let idx = 0;
      while ((match = nameRegex.exec(html)) !== null && idx < ips.length) {
        servers.push({
          name: match[1].trim(),
          ip: ips[idx],
          players: '未知',
          source: 'mcserver.cn'
        });
        idx++;
        if (servers.length >= 20) break;
      }
    } else {
      for (const card of cards.slice(0, 20)) {
        const nameMatch = card.match(/<h[34][^>]*>([^<]+)<\/h[34]>/i) || card.match(/title="([^"]+)"/i);
        const ipMatch = card.match(/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?/);
        const playersMatch = card.match(/(\d+)\s*\/\s*(\d+)/) || card.match(/在线[：:]\s*(\d+)/i);
        servers.push({
          name: nameMatch ? nameMatch[1].trim() : '未命名服务器',
          ip: ipMatch ? ipMatch[0] : '',
          players: playersMatch ? `${playersMatch[1]}/${playersMatch[2] || '?'}` : '未知',
          source: 'mcserver.cn'
        });
      }
    }

    // 兜底：如果解析不到，返回示例数据并标注
    if (!servers.length) {
      return json({
        success: true,
        servers: [
          { name: '示例服务器（解析失败）', ip: 'mc.example.com', players: '0/20', source: 'fallback' }
        ],
        note: '服务器网页面结构可能已变更，当前显示示例数据'
      });
    }

    return json({ success: true, servers });
  } catch (err) {
    return json({
      success: true,
      servers: [
        { name: '示例服务器（网络错误）', ip: 'mc.example.com', players: '0/20', source: 'fallback' }
      ],
      note: '无法连接我的世界服务器网：' + (err.message || String(err))
    });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }

  const path = (event.path || '').replace(/^\/\.netlify\/functions\/api\/?/, '').replace(/^\/api\/?/, '');
  const method = event.httpMethod;
  const store = getStore('bmcl-data');

  try {
    if (path === 'auth/register' && method === 'POST') return await handleRegister(event, store);
    if (path === 'auth/login' && method === 'POST') return await handleLogin(event, store);
    if (path === 'auth/profile' && method === 'GET') return await handleProfile(event, store);
    if (path === 'payment/submit' && method === 'POST') return await handlePaymentSubmit(event, store);
    if (path === 'admin/payments' && method === 'GET') return await handleAdminPayments(event, store);
    if (path === 'admin/approve' && method === 'POST') return await handleAdminApprove(event, store);
    if (path === 'servers/recommend' && method === 'GET') return await handleServersRecommend();

    return error('接口不存在', 404);
  } catch (err) {
    console.error('API error:', err);
    return error('服务器内部错误：' + (err.message || String(err)), 500);
  }
};
