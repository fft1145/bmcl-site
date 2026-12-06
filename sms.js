/** 阿里云短信验证码。需要在运行环境配置 AccessKey、短信签名和模板。 */

const crypto = require('node:crypto');

function encode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, (char) =>
    '%' + char.charCodeAt(0).toString(16).toUpperCase()
  );
}

async function sendSmsCode(env, phone, code) {
  const required = [
    'ALIYUN_ACCESS_KEY_ID',
    'ALIYUN_ACCESS_KEY_SECRET',
    'ALIYUN_SMS_SIGN_NAME',
    'ALIYUN_SMS_TEMPLATE_CODE'
  ];
  if (required.some((key) => !env[key])) {
    console.warn('SMS skipped: Aliyun SMS is not configured');
    return { ok: false, message: '短信服务尚未配置，请改用邮箱找回' };
  }

  const params = {
    AccessKeyId: env.ALIYUN_ACCESS_KEY_ID,
    Action: 'SendSms',
    Format: 'JSON',
    PhoneNumbers: phone,
    RegionId: env.ALIYUN_SMS_REGION || 'cn-hangzhou',
    SignName: env.ALIYUN_SMS_SIGN_NAME,
    SignatureMethod: 'HMAC-SHA1',
    SignatureNonce: crypto.randomUUID(),
    SignatureVersion: '1.0',
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    TemplateCode: env.ALIYUN_SMS_TEMPLATE_CODE,
    TemplateParam: JSON.stringify({ code }),
    Version: '2017-05-25'
  };
  const canonicalized = Object.keys(params).sort()
    .map((key) => encode(key) + '=' + encode(params[key]))
    .join('&');
  const stringToSign = 'POST&%2F&' + encode(canonicalized);
  params.Signature = crypto.createHmac('sha1', env.ALIYUN_ACCESS_KEY_SECRET + '&')
    .update(stringToSign)
    .digest('base64');

  try {
    const res = await fetch('https://dysmsapi.aliyuncs.com/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.Code !== 'OK') {
      console.error('Aliyun SMS error:', data.Code || res.status, data.Message || 'request failed');
      return { ok: false, message: '短信发送失败，请稍后再试或改用邮箱' };
    }
    return { ok: true };
  } catch (err) {
    console.error('Aliyun SMS unavailable:', err.message || err);
    return { ok: false, message: '短信服务暂时不可用，请稍后再试或改用邮箱' };
  }
}

module.exports = { sendSmsCode };
