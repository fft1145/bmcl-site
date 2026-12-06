-- BMCL 数据库表结构
-- 在 Netlify PostgreSQL 中执行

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
