import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { route } = require('./netlify/functions/api-core.js');
const { pgStore } = require('./pg-store.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8000);
const PUBLIC = path.join(__dirname, 'public');
const SESSION_SECRET = process.env.SESSION_SECRET || 'bmcl-dev-secret';
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';

// 数据库按需连接：启动阶段不阻塞，静态页面优先可用；连不上时接口返回 503
let store = null;
async function getStore() {
  if (store) return store;
  store = await pgStore();
  return store;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.zip': 'application/zip',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
};

async function serveStatic(req, res) {
  let pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  if (pathname === '/') pathname = '/index.html';
  const filePath = path.join(PUBLIC, pathname);
  if (!filePath.startsWith(PUBLIC)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  try {
    const stat = await fs.stat(filePath);
    if (stat.isDirectory()) {
      res.writeHead(301, { Location: pathname + '/' }); res.end(); return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Content-Length': stat.size });
    const data = await fs.readFile(filePath);
    res.end(data);
  } catch {
    res.writeHead(404); res.end('Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' });
    res.end(); return;
  }

  if (pathname.startsWith('/api/')) {
    let body = '';
    for await (const chunk of req) body += chunk;
    let data = {};
    try { data = JSON.parse(body || '{}'); } catch {}
    let apiStore;
    try {
      apiStore = await getStore();
    } catch (err) {
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'service_unavailable', message: '数据库暂不可用，请稍后再试' }));
      return;
    }
    const result = await route(pathname.slice(5), req.method, data, req.headers, apiStore, SESSION_SECRET, ADMIN_TOKEN, process.env);
    res.writeHead(result.statusCode, result.headers);
    res.end(result.body);
    return;
  }

  await serveStatic(req, res);
});

server.listen(PORT, () => {
  console.log('BMCL site + API listening on port ' + PORT);
});
