const { route } = require('./api-core.js');
const { pgStore } = require('../../pg-store.js');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
};

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }
  const path = (event.path || '').replace(/^\/\.netlify\/functions\/api\/?/, '').replace(/^\/api\/?/, '');
  const method = event.httpMethod;
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch {}
  const store = await pgStore();
  const secret = process.env.SESSION_SECRET || 'bmcl-dev-secret';
  const adminToken = process.env.ADMIN_TOKEN || '';
  try {
    return await route(path, method, body, event.headers, store, secret, adminToken, process.env);
  } catch (err) {
    console.error('API error:', err);
    return { statusCode: 500, headers: CORS_HEADERS, body: JSON.stringify({ success: false, message: '服务器内部错误：' + (err.message || String(err)) }) };
  }
};
