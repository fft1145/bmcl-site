/**
 * PostgreSQL 持久化存储层（同时供 Netlify Functions 与普通 Node.js 服务器使用）
 */

const { Pool } = require('pg');

// 从环境变量读取数据库连接
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://netlifydb_owner:npg_XcCqjJ1ixkM9@ep-snowy-base-betqan0i.c-9.us-east-2.db.netlify.com/netlifydb?sslmode=require';

let pool;

function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: DATABASE_URL,
      ssl: { rejectUnauthorized: false },
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000
    });
  }
  return pool;
}

// 初始化表结构
async function initSchema() {
  const client = await getPool().connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        username VARCHAR(24) PRIMARY KEY,
        salt VARCHAR(64) NOT NULL,
        hash VARCHAR(64) NOT NULL,
        iterations INTEGER DEFAULT 100000,
        email VARCHAR(100) DEFAULT '',
        phone VARCHAR(20) DEFAULT '',
        ip VARCHAR(45) DEFAULT '',
        os VARCHAR(100) DEFAULT '',
        config JSONB DEFAULT '{}',
        premium BOOLEAN DEFAULT FALSE,
        premium_until TIMESTAMP,
        banned BOOLEAN DEFAULT FALSE,
        disabled_features JSONB DEFAULT '[]',
        created_at TIMESTAMP DEFAULT NOW(),
        last_login_at TIMESTAMP DEFAULT NOW(),
        password_changed_at TIMESTAMP
      );
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMP;
      CREATE TABLE IF NOT EXISTS payments (
        id VARCHAR(64) PRIMARY KEY,
        username VARCHAR(24) NOT NULL,
        order_id VARCHAR(100) NOT NULL,
        amount DECIMAL(10,2) DEFAULT 5,
        note TEXT DEFAULT '',
        contact VARCHAR(100) DEFAULT '',
        status VARCHAR(20) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT NOW(),
        reviewed_at TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS notices (
        id VARCHAR(64) PRIMARY KEY,
        title VARCHAR(100) NOT NULL,
        content TEXT NOT NULL,
        level VARCHAR(20) DEFAULT 'info',
        published BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_payments_username ON payments(username);
      CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
      CREATE INDEX IF NOT EXISTS idx_notices_published ON notices(published);
      CREATE TABLE IF NOT EXISTS password_resets (
        id BIGSERIAL PRIMARY KEY,
        username VARCHAR(24) NOT NULL REFERENCES users(username) ON DELETE CASCADE,
        channel VARCHAR(10) NOT NULL,
        destination VARCHAR(100) NOT NULL,
        code_hash VARCHAR(64) DEFAULT '',
        verify_token TEXT DEFAULT '',
        attempts INTEGER DEFAULT 0,
        expires_at TIMESTAMP NOT NULL,
        used_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(username, channel, created_at DESC);
    `);
  } finally {
    client.release();
  }
}

// 将数据库行转换为应用对象
function rowToUser(row) {
  if (!row) return null;
  return {
    username: row.username,
    salt: row.salt,
    hash: row.hash,
    iterations: row.iterations,
    email: row.email || '',
    phone: row.phone || '',
    ip: row.ip || '',
    os: row.os || '',
    config: row.config || {},
    premium: row.premium,
    premiumUntil: row.premium_until ? row.premium_until.toISOString() : null,
    banned: row.banned,
    disabledFeatures: row.disabled_features || [],
    createdAt: row.created_at ? row.created_at.toISOString() : new Date().toISOString(),
    lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : new Date().toISOString(),
    passwordChangedAt: row.password_changed_at ? row.password_changed_at.toISOString() : null
  };
}

function rowToPayment(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    orderId: row.order_id,
    amount: parseFloat(row.amount),
    note: row.note || '',
    contact: row.contact || '',
    status: row.status,
    createdAt: row.created_at ? row.created_at.toISOString() : new Date().toISOString(),
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null
  };
}

function rowToNotice(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    level: row.level,
    published: row.published,
    createdAt: row.created_at ? row.created_at.toISOString() : new Date().toISOString()
  };
}

function rowToPasswordReset(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    channel: row.channel,
    destination: row.destination,
    codeHash: row.code_hash || '',
    verifyToken: row.verify_token || '',
    attempts: Number(row.attempts) || 0,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    usedAt: row.used_at ? row.used_at.toISOString() : null,
    createdAt: row.created_at ? row.created_at.toISOString() : new Date().toISOString()
  };
}

async function pgStore() {
  await initSchema();
  const p = getPool();

  return {
    async getUser(username) {
      const res = await p.query('SELECT * FROM users WHERE username = $1', [String(username).toLowerCase()]);
      return rowToUser(res.rows[0]);
    },

    async saveUser(user) {
      await p.query(`
        INSERT INTO users (username, salt, hash, iterations, email, phone, ip, os, config, premium, premium_until, banned, disabled_features, created_at, last_login_at, password_changed_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        ON CONFLICT (username) DO UPDATE SET
          salt = EXCLUDED.salt,
          hash = EXCLUDED.hash,
          iterations = EXCLUDED.iterations,
          email = EXCLUDED.email,
          phone = EXCLUDED.phone,
          ip = EXCLUDED.ip,
          os = EXCLUDED.os,
          config = EXCLUDED.config,
          premium = EXCLUDED.premium,
          premium_until = EXCLUDED.premium_until,
          banned = EXCLUDED.banned,
          disabled_features = EXCLUDED.disabled_features,
          password_changed_at = EXCLUDED.password_changed_at,
          last_login_at = EXCLUDED.last_login_at
      `, [
        user.username.toLowerCase(),
        user.salt,
        user.hash,
        user.iterations || 100000,
        user.email || '',
        user.phone || '',
        user.ip || '',
        user.os || '',
        JSON.stringify(user.config || {}),
        Boolean(user.premium),
        user.premiumUntil ? new Date(user.premiumUntil) : null,
        Boolean(user.banned),
        JSON.stringify(user.disabledFeatures || []),
        user.createdAt ? new Date(user.createdAt) : new Date(),
        user.lastLoginAt ? new Date(user.lastLoginAt) : new Date(),
        user.passwordChangedAt ? new Date(user.passwordChangedAt) : null
      ]);
    },

    async getLatestPasswordReset(username, channel) {
      const res = await p.query(`
        SELECT * FROM password_resets
        WHERE username = $1 AND channel = $2
        ORDER BY created_at DESC, id DESC LIMIT 1
      `, [String(username).toLowerCase(), channel]);
      return rowToPasswordReset(res.rows[0]);
    },

    async savePasswordReset(reset) {
      const client = await p.connect();
      try {
        await client.query('BEGIN');
        await client.query(`
          UPDATE password_resets SET used_at = NOW()
          WHERE username = $1 AND channel = $2 AND used_at IS NULL
        `, [reset.username.toLowerCase(), reset.channel]);
        const res = await client.query(`
          INSERT INTO password_resets (username, channel, destination, code_hash, verify_token, attempts, expires_at, created_at)
          VALUES ($1, $2, $3, $4, $5, 0, $6, NOW())
          RETURNING *
        `, [
          reset.username.toLowerCase(),
          reset.channel,
          reset.destination,
          reset.codeHash || '',
          reset.verifyToken || '',
          new Date(reset.expiresAt)
        ]);
        await client.query('COMMIT');
        return rowToPasswordReset(res.rows[0]);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async incrementPasswordResetAttempts(id) {
      const res = await p.query(`
        UPDATE password_resets SET attempts = attempts + 1
        WHERE id = $1 AND used_at IS NULL RETURNING attempts
      `, [id]);
      return res.rows[0] ? Number(res.rows[0].attempts) : 5;
    },

    async consumePasswordReset(id) {
      const res = await p.query(`
        UPDATE password_resets SET used_at = NOW()
        WHERE id = $1 AND used_at IS NULL AND expires_at > NOW()
        RETURNING id
      `, [id]);
      return Boolean(res.rows[0]);
    },

    async getPayment(id) {
      const res = await p.query('SELECT * FROM payments WHERE id = $1', [id]);
      return rowToPayment(res.rows[0]);
    },

    async savePayment(payment) {
      await p.query(`
        INSERT INTO payments (id, username, order_id, amount, note, contact, status, created_at, reviewed_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          reviewed_at = EXCLUDED.reviewed_at
      `, [
        payment.id,
        payment.username,
        payment.orderId,
        payment.amount || 5,
        payment.note || '',
        payment.contact || '',
        payment.status || 'pending',
        payment.createdAt ? new Date(payment.createdAt) : new Date(),
        payment.reviewedAt ? new Date(payment.reviewedAt) : null
      ]);
    },

    async listPayments() {
      const res = await p.query('SELECT * FROM payments ORDER BY created_at DESC');
      return res.rows.map(rowToPayment);
    },

    async listUsers() {
      const res = await p.query('SELECT * FROM users ORDER BY created_at DESC');
      return res.rows.map(rowToUser);
    },

    async saveNotice(notice) {
      await p.query(`
        INSERT INTO notices (id, title, content, level, published, created_at)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (id) DO UPDATE SET
          title = EXCLUDED.title,
          content = EXCLUDED.content,
          level = EXCLUDED.level,
          published = EXCLUDED.published
      `, [
        notice.id,
        notice.title,
        notice.content,
        notice.level || 'info',
        notice.published !== false,
        notice.createdAt ? new Date(notice.createdAt) : new Date()
      ]);
    },

    async listNotices() {
      const res = await p.query('SELECT * FROM notices ORDER BY created_at DESC');
      return res.rows.map(rowToNotice);
    },

    async deleteNotice(id) {
      const res = await p.query('DELETE FROM notices WHERE id = $1 RETURNING id', [id]);
      return Boolean(res.rows[0]);
    }
  };
}

module.exports = { pgStore, getPool };
