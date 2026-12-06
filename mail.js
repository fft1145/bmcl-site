/**
 * 邮件验证码直接复用主网站 fft-api 的 Resend/Brevo 配置。
 * BMCL 后端不接触主网站密钥，只在服务端调用其发送与校验接口。
 */

const DEFAULT_API_BASE = 'https://fgame12.netlify.app';

function timeoutSignal(ms) {
  return typeof AbortSignal !== 'undefined' && AbortSignal.timeout
    ? AbortSignal.timeout(ms)
    : undefined;
}

async function post(env, path, body) {
  const base = String(env.MAIL_API_BASE || DEFAULT_API_BASE).replace(/\/+$/, '');
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: timeoutSignal(10000)
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, data };
}

async function sendEmailCode(env, email, username) {
  try {
    const { ok, data } = await post(env, '/api/send-code', {
      email,
      playerName: username,
      edition: 'BMCL'
    });
    if (!ok || !data.success || !data.verifyToken) {
      return { ok: false, message: data.message || '邮件验证码发送失败' };
    }
    return { ok: true, verifyToken: data.verifyToken };
  } catch (err) {
    console.error('main-site mail service unavailable:', err.message || err);
    return { ok: false, message: '主网站邮件服务暂时不可用，请稍后再试' };
  }
}

async function verifyEmailCode(env, email, code, verifyToken) {
  try {
    const { ok, data } = await post(env, '/api/verify-code', {
      email,
      code,
      verifyToken
    });
    return {
      valid: Boolean(ok && data.success),
      message: data.message || (ok ? '验证成功' : '验证码校验失败')
    };
  } catch (err) {
    console.error('main-site verification unavailable:', err.message || err);
    return { valid: false, message: '主网站验证服务暂时不可用，请稍后再试' };
  }
}

module.exports = { sendEmailCode, verifyEmailCode };
