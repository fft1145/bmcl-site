const { getStore } = require('@netlify/blobs');
const { route } = require('../../api-core.js');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Content-Type': 'application/json'
};

function blobStore() {
  const store = getStore('bmcl-data');
  return {
    async getUser(username) {
      return await store.get(`user:${String(username).toLowerCase()}`, { type: 'json' });
    },
    async saveUser(user) {
      await store.set(`user:${user.username.toLowerCase()}`, JSON.stringify(user));
    },
    async getPayment(id) {
      return await store.get(`payment:${id}`, { type: 'json' });
    },
    async savePayment(payment) {
      await store.set(`payment:${payment.id}`, JSON.stringify(payment));
    },
    async listPayments() {
      const { blobs } = await store.list({ prefix: 'payment:' });
      const payments = [];
      for (const blob of blobs) {
        const data = await store.get(blob.key, { type: 'json' });
        if (data) payments.push(data);
      }
      return payments;
    }
  };
}

exports.handler = async (event) => {
  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: CORS_HEADERS, body: '' };
  }
  const path = (event.path || '').replace(/^\/\.netlify\/functions\/api\/?/, '').replace(/^\/api\/?/, '');
  const method = event.httpMethod;
  let body = {};
  try { body = JSON.parse(event.body || '{}'); } catch {}
  const store = blobStore();
  const secret = process.env.SESSION_SECRET || 'bmcl-dev-secret';
  const adminToken = process.env.ADMIN_TOKEN || '';
  try {
    return await route(path, method, body, event.headers, store, secret, adminToken);
  } catch (err) {
    console.error('API error:', err);
    return { statusCode: 500, headers: CORS_HEADERS, body: JSON.stringify({ success: false, message: '服务器内部错误：' + (err.message || String(err)) }) };
  }
};
