/**
 * BMCL API 核心逻辑（同时供 Netlify Functions 与普通 Node.js 服务器使用）
 */

const crypto = require('node:crypto');
const { sendEmailCode, verifyEmailCode } = require('../../mail.js');
const { sendSmsCode } = require('../../sms.js');

const PBKDF2_ITERATIONS = 100000;
const SESSION_TTL = 7 * 24 * 3600;
const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const RESET_CODE_RESEND_MS = 60 * 1000;
const RESET_MAX_ATTEMPTS = 5;

function json(data, status = 200) {
  return { statusCode: status, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }, body: JSON.stringify(data) };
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

function createToken(payload, secret) {
  const body = Buffer.from(JSON.stringify({ ...payload, iat: Date.now(), exp: Date.now() + SESSION_TTL * 1000 })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

function verifyToken(token, secret) {
  try {
    const [body, signature] = String(token || '').split('.');
    if (!body || !signature) return null;
    const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
    if (!crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

function bearer(headers) {
  const auth = headers.authorization || headers.Authorization || '';
  return auth.replace(/^Bearer\s+/i, '').trim();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizePhone(value) {
  return String(value || '').trim().replace(/[\s()\-]/g, '');
}

function validEmail(email) {
  return email.length <= 100 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function validPhone(phone) {
  return /^(?:\+[1-9]\d{6,14}|1[3-9]\d{9})$/.test(phone);
}

function resetCodeHash(secret, username, channel, code) {
  return crypto.createHmac('sha256', secret)
    .update([String(username).toLowerCase(), channel, code].join(':'))
    .digest('hex');
}

function resetRequested() {
  return json({ success: true, message: '如果账号与联系方式匹配，验证码已发送，请注意查收' });
}

function maskDestination(channel, value) {
  if (channel === 'email') {
    const [name, domain] = String(value).split('@');
    if (!domain) return value;
    return name.slice(0, 2) + '***@' + domain;
  }
  return String(value).replace(/^(\+?\d{3})\d+(\d{4})$/, '$1****$2');
}

function publicUser(user) {
  if (!user) return null;
  return {
    username: user.username,
    premium: Boolean(user.premium),
    premiumUntil: user.premiumUntil || null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
    banned: Boolean(user.banned),
    disabledFeatures: user.disabledFeatures || []
  };
}

function adminUser(user) {
  if (!user) return null;
  return {
    username: user.username,
    email: user.email || '',
    phone: user.phone || '',
    ip: user.ip || '',
    os: user.os || '',
    config: user.config || {},
    premium: Boolean(user.premium),
    premiumUntil: user.premiumUntil || null,
    banned: Boolean(user.banned),
    disabledFeatures: user.disabledFeatures || [],
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt
  };
}

async function handleRegister(body, store, secret) {
  const { username, password } = body;
  const email = normalizeEmail(body.email);
  const phone = normalizePhone(body.phone);
  const name = String(username || '').trim();
  if (!name || name.length < 2 || name.length > 24) return error('用户名需为 2 到 24 位');
  if (!/^[a-zA-Z0-9_\-]+$/.test(name)) return error('用户名只能包含字母、数字、下划线和短横线');
  if (!password || String(password).length < 6) return error('密码至少 6 位');
  if (Boolean(email) === Boolean(phone)) return error('请填写邮箱或手机号其中一项，用于找回密码');
  if (email && !validEmail(email)) return error('邮箱格式不正确');
  if (phone && !validPhone(phone)) return error('手机号格式不正确');
  const existing = await store.getUser(name);
  if (existing) return error('用户名已被注册', 409);
  const { salt, hash, iterations } = hashPassword(password);
  const user = {
    username: name,
    salt, hash, iterations,
    email,
    phone,
    ip: '',
    os: '',
    config: {},
    premium: false,
    premiumUntil: null,
    banned: false,
    disabledFeatures: [],
    createdAt: new Date().toISOString(),
    lastLoginAt: new Date().toISOString()
  };
  await store.saveUser(user);
  const token = createToken({ sub: name, role: 'user' }, secret);
  return json({ success: true, token, user: publicUser(user) });
}

async function handleLogin(body, headers, store, secret) {
  const { username, password, ip, os, config } = body;
  const name = String(username || '').trim();
  if (!name || !password) return error('请输入用户名和密码');
  const user = await store.getUser(name);
  if (!user || !verifyPassword(password, user)) return error('用户名或密码错误', 401);
  if (user.banned) return error('账号已被封禁，请联系管理员', 403);
  user.lastLoginAt = new Date().toISOString();
  if (ip) user.ip = String(ip).slice(0, 45);
  if (os) user.os = String(os).slice(0, 100);
  if (config && typeof config === 'object') user.config = config;
  await store.saveUser(user);
  const token = createToken({ sub: user.username, role: 'user' }, secret);
  return json({ success: true, token, user: publicUser(user) });
}

async function handleForgotPassword(body, store, secret, env) {
  const name = String(body.username || '').trim().toLowerCase();
  if (!name) return error('请输入启动器账号');
  const user = await store.getUser(name);
  if (!user || user.banned) return resetRequested();
  const channel = user.email ? 'email' : (user.phone ? 'phone' : '');
  if (!channel) return error('该账号未绑定邮箱或手机号，请联系管理员重置密码');
  const destination = channel === 'email' ? user.email : user.phone;
  const latest = await store.getLatestPasswordReset(name, channel);
  if (latest && Date.now() - new Date(latest.createdAt).getTime() < RESET_CODE_RESEND_MS) {
    return error('验证码发送过于频繁，请 1 分钟后重试', 429);
  }
  const expiresAt = new Date(Date.now() + RESET_CODE_TTL_MS).toISOString();
  if (channel === 'email') {
    const sent = await sendEmailCode(env, destination, user.username);
    if (!sent.ok) return error(sent.message || '邮件发送失败，请稍后再试', 502);
    await store.savePasswordReset({
      username: name,
      channel,
      destination,
      codeHash: '',
      verifyToken: sent.verifyToken,
      expiresAt
    });
  } else {
    const code = String(crypto.randomInt(100000, 1000000));
    const sent = await sendSmsCode(env, destination, code);
    if (!sent.ok) return error(sent.message || '短信发送失败，请稍后再试', 502);
    await store.savePasswordReset({
      username: name,
      channel,
      destination,
      codeHash: resetCodeHash(secret, name, channel, code),
      verifyToken: '',
      expiresAt
    });
  }
  return json({
    success: true,
    channel,
    masked: maskDestination(channel, destination),
    message: channel === 'email' ? '验证码已发送到注册邮箱' : '验证码已发送到注册手机号'
  });
}

async function handleResetPassword(body, store, secret, env) {
  const name = String(body.username || '').trim().toLowerCase();
  const code = String(body.code || '').trim();
  const password = String(body.password || '');
  if (!name) return error('请输入启动器账号');
  if (!/^\d{6}$/.test(code)) return error('验证码为 6 位数字');
  if (password.length < 6) return error('新密码至少 6 位');
  const user = await store.getUser(name);
  if (!user) return error('账号不存在', 404);
  if (user.banned) return error('账号已被封禁，请联系管理员', 403);
  const channel = user.email ? 'email' : (user.phone ? 'phone' : '');
  if (!channel) return error('该账号未绑定邮箱或手机号，请联系管理员重置密码');
  const reset = await store.getLatestPasswordReset(name, channel);
  if (!reset) return error('请先获取验证码');
  if (reset.usedAt) return error('验证码已使用，请重新获取');
  if (new Date(reset.expiresAt).getTime() < Date.now()) return error('验证码已过期，请重新获取');
  if (reset.attempts >= RESET_MAX_ATTEMPTS) return error('验证码错误次数过多，请重新获取');

  let valid = false;
  let message = '验证码不正确';
  if (channel === 'email') {
    const checked = await verifyEmailCode(env, user.email, code, reset.verifyToken);
    valid = checked.valid;
    message = checked.message;
  } else {
    const expected = reset.codeHash || '';
    const actual = resetCodeHash(secret, name, channel, code);
    valid = expected.length === actual.length &&
      crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
  }
  if (!valid) {
    await store.incrementPasswordResetAttempts(reset.id);
    return error(message || '验证码不正确', 400);
  }
  const consumed = await store.consumePasswordReset(reset.id);
  if (!consumed) return error('验证码已失效，请重新获取');

  const { salt, hash, iterations } = hashPassword(password);
  user.salt = salt;
  user.hash = hash;
  user.iterations = iterations;
  user.passwordChangedAt = new Date().toISOString();
  await store.saveUser(user);
  return json({ success: true, message: '密码已重置，请使用新密码登录' });
}

async function handleProfile(headers, store, secret) {
  const session = verifyToken(bearer(headers), secret);
  if (!session || session.role !== 'user') return error('登录已失效，请重新登录', 401);
  const user = await store.getUser(session.sub);
  if (!user) return error('账号不存在', 404);
  if (user.banned) return error('账号已被封禁', 403);
  const passwordChangedAt = user.passwordChangedAt ? new Date(user.passwordChangedAt).getTime() : 0;
  if (passwordChangedAt && (!session.iat || session.iat < passwordChangedAt)) {
    return error('登录已失效：密码已修改，请重新登录', 401);
  }
  return json({ success: true, user: publicUser(user) });
}

async function handlePaymentSubmit(body, headers, store, secret) {
  const session = verifyToken(bearer(headers), secret);
  if (!session || session.role !== 'user') return error('请先登录启动器账号', 401);
  const { orderId, amount, note, contact } = body;
  const order = String(orderId || '').trim();
  if (!order) return error('请填写爱发电订单号或支付凭证号');
  const payment = { id: `pay_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`, username: session.sub, orderId: order, amount: Number(amount) || 5, note: String(note || '').trim().slice(0, 500), contact: String(contact || '').trim().slice(0, 100), status: 'pending', createdAt: new Date().toISOString() };
  await store.savePayment(payment);
  return json({ success: true, message: '单据已提交，请等待管理员审核', payment });
}

function requireAdmin(headers, adminToken) {
  const token = bearer(headers);
  return adminToken && token === adminToken;
}

async function handleAdminPayments(headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const payments = await store.listPayments();
  payments.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return json({ success: true, payments });
}

async function handleAdminApprove(body, headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const { paymentId, approve, days } = body;
  if (!paymentId) return error('缺少 paymentId');
  const payment = await store.getPayment(paymentId);
  if (!payment) return error('单据不存在', 404);
  const user = await store.getUser(payment.username);
  if (!user) return error('用户不存在', 404);
  if (approve) {
    const durationDays = Number(days) || 365;
    user.premium = true;
    user.premiumUntil = new Date(Date.now() + durationDays * 24 * 3600 * 1000).toISOString();
    await store.saveUser(user);
    payment.status = 'approved';
  } else {
    payment.status = 'rejected';
  }
  payment.reviewedAt = new Date().toISOString();
  await store.savePayment(payment);
  return json({ success: true, payment, user: publicUser(user) });
}

async function handleAdminUsers(headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const users = await store.listUsers();
  return json({ success: true, users: users.map(adminUser) });
}

async function handleAdminBan(body, headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const { username, banned } = body;
  if (!username) return error('缺少用户名');
  const user = await store.getUser(username);
  if (!user) return error('用户不存在', 404);
  user.banned = Boolean(banned);
  await store.saveUser(user);
  return json({ success: true, user: adminUser(user) });
}

async function handleAdminFeature(body, headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const { username, feature, disabled } = body;
  if (!username || !feature) return error('缺少参数');
  const user = await store.getUser(username);
  if (!user) return error('用户不存在', 404);
  user.disabledFeatures = user.disabledFeatures || [];
  if (disabled) {
    if (!user.disabledFeatures.includes(feature)) user.disabledFeatures.push(feature);
  } else {
    user.disabledFeatures = user.disabledFeatures.filter(f => f !== feature);
  }
  await store.saveUser(user);
  return json({ success: true, user: adminUser(user) });
}

async function handleAdminAnnounce(body, headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  const { title, content, level } = body;
  if (!title || !content) return error('标题和内容不能为空');
  const notice = {
    id: `notice_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    title: String(title).slice(0, 100),
    content: String(content).slice(0, 2000),
    level: ['info', 'warning', 'danger'].includes(level) ? level : 'info',
    createdAt: new Date().toISOString(),
    published: true
  };
  await store.saveNotice(notice);
  return json({ success: true, notice });
}

async function handleAdminAnnounceRemove(body, headers, store, adminToken) {
  if (!requireAdmin(headers, adminToken)) return error('管理员令牌无效', 401);
  if (!body.id) return error('缺少公告 ID');
  const removed = await store.deleteNotice(String(body.id));
  if (!removed) return error('公告不存在', 404);
  return json({ success: true });
}

async function handleNotices(store) {
  try {
    const notices = await store.listNotices();
    return json({ success: true, notices: notices.filter(n => n.published).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)) });
  } catch (err) {
    console.error('load notices failed:', err);
    return json({ success: true, notices: [] });
  }
}

async function handleServersRecommend() {
  const url = 'https://play.mcmod.cn/';
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36', Referer: 'https://play.mcmod.cn/' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const html = await res.text();
    const servers = [];
    const cardRegex = /<div[^>]*class="[^"]*server[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
    const cards = html.match(cardRegex) || [];
    if (!cards.length) {
      const ipRegex = /(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?/g;
      const nameRegex = /<h[234][^>]*>([^<]{2,60})<\/h[234]>/g;
      const ips = html.match(ipRegex) || [];
      let match;
      let idx = 0;
      while ((match = nameRegex.exec(html)) !== null && idx < ips.length) {
        servers.push({ name: match[1].trim(), ip: ips[idx], players: '未知', source: 'play.mcmod.cn' });
        idx++;
        if (servers.length >= 20) break;
      }
    } else {
      for (const card of cards.slice(0, 20)) {
        const nameMatch = card.match(/<h[234][^>]*>([^<]+)<\/h[234]>/i) || card.match(/title="([^"]+)"/i);
        const ipMatch = card.match(/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?/);
        const playersMatch = card.match(/(\d+)\s*\/\s*(\d+)/) || card.match(/在线[：:]\s*(\d+)/i);
        servers.push({ name: nameMatch ? nameMatch[1].trim() : '未命名服务器', ip: ipMatch ? ipMatch[0] : '', players: playersMatch ? `${playersMatch[1]}/${playersMatch[2] || '?'}` : '未知', source: 'play.mcmod.cn' });
      }
    }
    if (!servers.length) {
      return json({ success: true, servers: [{ name: '示例服务器（解析失败）', ip: 'mc.example.com', players: '0/20', source: 'fallback' }], note: 'MC百科服务器页面结构可能已变更，当前显示示例数据' });
    }
    return json({ success: true, servers });
  } catch (err) {
    return json({ success: true, servers: [{ name: '示例服务器（网络错误）', ip: 'mc.example.com', players: '0/20', source: 'fallback' }], note: '无法连接MC百科服务器列表：' + (err.message || String(err)) });
  }
}

async function route(path, method, body, headers, store, secret, adminToken, env) {
  env = env || process.env;
  if (path === 'auth/register' && method === 'POST') return handleRegister(body, store, secret);
  if (path === 'auth/login' && method === 'POST') return handleLogin(body, headers, store, secret);
  if (path === 'auth/forgot-password' && method === 'POST') return handleForgotPassword(body, store, secret, env);
  if (path === 'auth/reset-password' && method === 'POST') return handleResetPassword(body, store, secret, env);
  if (path === 'auth/profile' && method === 'GET') return handleProfile(headers, store, secret);
  if (path === 'payment/submit' && method === 'POST') return handlePaymentSubmit(body, headers, store, secret);
  if (path === 'admin/payments' && method === 'GET') return handleAdminPayments(headers, store, adminToken);
  if (path === 'admin/approve' && method === 'POST') return handleAdminApprove(body, headers, store, adminToken);
  if (path === 'admin/users' && method === 'GET') return handleAdminUsers(headers, store, adminToken);
  if (path === 'admin/ban' && method === 'POST') return handleAdminBan(body, headers, store, adminToken);
  if (path === 'admin/feature' && method === 'POST') return handleAdminFeature(body, headers, store, adminToken);
  if (path === 'admin/announce' && method === 'POST') return handleAdminAnnounce(body, headers, store, adminToken);
  if (path === 'admin/announce-remove' && method === 'POST') return handleAdminAnnounceRemove(body, headers, store, adminToken);
  if (path === 'notices' && method === 'GET') return handleNotices(store);
  if (path === 'servers/recommend' && method === 'GET') return handleServersRecommend();
  return error('接口不存在', 404);
}

module.exports = { route, json, error };
