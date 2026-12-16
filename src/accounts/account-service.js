const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')
const { AppError } = require('../errors')
const { CredentialVault } = require('../security/credential-vault')

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
const QR_TTL_MS = 2 * 60 * 1000
const EMAIL_VERIFICATION_TTL_MS = 60 * 60 * 1000
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000
const EMAIL_LOGIN_CODE_TTL_MS = 5 * 60 * 1000
const EMAIL_LOGIN_CODE_COOLDOWN_MS = 30 * 1000
const EMAIL_LOGIN_CODE_MAX_ATTEMPTS = 5
const ANONYMOUS_PLATFORM_TTL_MS = 7 * 24 * 60 * 60 * 1000
const ANONYMOUS_USER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000
const DUMMY_PASSWORD_HASH =
  `scrypt$${Buffer.alloc(16).toString('hex')}$${Buffer.alloc(64).toString('hex')}`

function hashToken(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex')
}

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase()
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new AppError(
      'INVALID_EMAIL',
      '请输入有效的邮箱地址',
      400,
    )
  }
  return email
}

function validatePassword(value) {
  const password = String(value || '')
  if (password.length < 8 || password.length > 128) {
    throw new AppError(
      'INVALID_PASSWORD',
      '密码长度需要为 8 至 128 个字符',
      400,
    )
  }
  return password
}

function getFrontendBaseUrl() {
  return String(
    process.env.MINIMO_FRONTEND_URL ||
      String(process.env.CORS_ALLOW_ORIGIN || '')
        .split(',')[0]
        .trim() ||
      'http://127.0.0.1:3001',
  ).replace(/\/+$/, '')
}

function derivePassword(password, salt, length) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, length, (error, derived) => {
      if (error) reject(error)
      else resolve(derived)
    })
  })
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16)
  const derived = await derivePassword(password, salt, 64)
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`
}

async function verifyPassword(password, encoded) {
  const [algorithm, saltHex, hashHex] = String(encoded || '').split('$')
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false
  try {
    const expected = Buffer.from(hashHex, 'hex')
    const actual = await derivePassword(
      password,
      Buffer.from(saltHex, 'hex'),
      expected.length,
    )
    return timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

const { timingSafeEqual } = crypto

function safeUser(row) {
  return {
    id: String(row.id),
    type: String(row.type || 'anonymous'),
    email: row.email ? String(row.email) : null,
    emailVerified: Boolean(row.email_verified_at),
    displayName: row.display_name
      ? String(row.display_name)
      : row.email
        ? String(row.email).split('@')[0]
        : null,
  }
}

const HISTORY_PLATFORMS = new Set([
  'netease',
  'qishui',
  'qq',
  'kugou',
  'local',
])

function normalizeUserHistoryTrack(track) {
  const platform = String(track?.platform || '').trim()
  const id = String(track?.id || track?.trackId || '').trim()
  const title = String(track?.title || track?.name || '').trim()
  if (!HISTORY_PLATFORMS.has(platform) || !id || !title) {
    throw new AppError(
      'INVALID_TRACK',
      '最近播放歌曲数据不完整',
      400,
    )
  }
  return {
    platform,
    id: id.slice(0, 128),
    title: title.slice(0, 200),
    artists: (
      Array.isArray(track?.artists)
        ? track.artists
        : Array.isArray(track?.ar)
          ? track.ar
          : []
    )
      .slice(0, 20)
      .map((artist) => ({
        id: String(artist?.id || '').slice(0, 128),
        name: String(artist?.name || '').slice(0, 100),
      })),
    album: track?.album || track?.al
      ? {
          id: String(
            (track.album || track.al)?.id || '',
          ).slice(0, 128),
          title: String(
            (track.album || track.al)?.title ||
              (track.album || track.al)?.name ||
              '',
          ).slice(0, 200),
          coverUrl: String(
            (track.album || track.al)?.coverUrl ||
              (track.album || track.al)?.picUrl ||
              '',
          ).slice(0, 2_000),
        }
      : null,
    coverUrl: String(track?.coverUrl || '').slice(0, 2_000),
    durationMs: Math.max(
      0,
      Number(track?.durationMs ?? track?.dt) || 0,
    ),
  }
}

function safeMembership(row) {
  if (!row) {
    return {
      status: 'unknown',
      tier: null,
      level: null,
      year: false,
      expiresAt: null,
      verifiedAt: null,
    }
  }
  return {
    status: String(row.membership_status || 'unknown'),
    tier: row.membership_tier
      ? String(row.membership_tier)
      : null,
    level: row.membership_level
      ? Number(row.membership_level)
      : null,
    year: Boolean(row.membership_year),
    expiresAt: row.membership_expires_at ?? row.expires_at
      ? Number(row.membership_expires_at ?? row.expires_at)
      : null,
    verifiedAt: row.membership_verified_at ?? row.verified_at
      ? Number(row.membership_verified_at ?? row.verified_at)
      : null,
  }
}

function safeAccount(row, membership = null) {
  if (!row) return null
  return {
    id: String(row.platform_user_id || ''),
    nickname: String(row.nickname || ''),
    avatarUrl: String(row.avatar_url || ''),
    connectedAt: Number(row.created_at) || null,
    lastVerifiedAt: Number(row.last_verified_at) || null,
    membership: safeMembership(membership),
  }
}

class AccountService {
  constructor({
    service,
    databaseFile,
    credentialVault,
    emailSender,
  } = {}) {
    this.service = service
    this.emailSender = emailSender || { configured: false }
    const filename =
      databaseFile ||
      process.env.DATABASE_FILE ||
      path.join(process.cwd(), 'data', 'minimo.sqlite')
    if (filename !== ':memory:') {
      fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true })
    }
    this.db = new DatabaseSync(filename)
    if (filename !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL')
    }
    this.db.exec('PRAGMA foreign_keys = ON')
    this.vault =
      credentialVault ||
      new CredentialVault({
        masterKey: process.env.CREDENTIAL_MASTER_KEY,
      })
    this.createSchema()
  }

  createSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS minimo_users (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'anonymous',
        email TEXT,
        email_verified_at INTEGER,
        password_hash TEXT,
        display_name TEXT,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS minimo_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS platform_accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        platform_user_id TEXT NOT NULL,
        nickname TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        last_verified_at INTEGER,
        membership_status TEXT NOT NULL DEFAULT 'unknown',
        membership_tier TEXT,
        membership_level INTEGER,
        membership_year INTEGER NOT NULL DEFAULT 0,
        membership_expires_at INTEGER,
        membership_verified_at INTEGER,
        UNIQUE(user_id, platform),
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS platform_credentials (
        platform_account_id TEXT PRIMARY KEY,
        encrypted_payload TEXT NOT NULL,
        iv TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        key_version INTEGER NOT NULL,
        expires_at INTEGER,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (platform_account_id)
          REFERENCES platform_accounts(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS qr_login_sessions (
        login_id_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        provider_key TEXT NOT NULL,
        type TEXT NOT NULL,
        status TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS user_history (
        user_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        track_id TEXT NOT NULL,
        title TEXT NOT NULL,
        artists_json TEXT NOT NULL DEFAULT '[]',
        album_json TEXT,
        cover_url TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        played_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, platform, track_id),
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS user_playlists (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS user_playlists_user_updated
      ON user_playlists(user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS user_playlist_items (
        playlist_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        track_id TEXT NOT NULL,
        title TEXT NOT NULL,
        artists_json TEXT NOT NULL DEFAULT '[]',
        album_json TEXT,
        cover_url TEXT NOT NULL DEFAULT '',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (playlist_id, platform, track_id),
        FOREIGN KEY (playlist_id)
          REFERENCES user_playlists(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS email_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT,
        email TEXT NOT NULL,
        purpose TEXT NOT NULL,
        encrypted_code TEXT,
        iv TEXT,
        auth_tag TEXT,
        key_version INTEGER,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        used_at INTEGER,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS email_tokens_email_purpose
      ON email_tokens(email, purpose);

      CREATE INDEX IF NOT EXISTS email_tokens_user_purpose
      ON email_tokens(user_id, purpose);
    `)
    this.ensureUserColumns()
    this.ensurePlatformAccountSchema()
    this.migrateLegacyEmailTables()
    this.db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS minimo_users_email_unique
      ON minimo_users(email)
      WHERE email IS NOT NULL;
    `)
  }

  ensureUserColumns() {
    const columns = new Set(
      this.db
        .prepare('PRAGMA table_info(minimo_users)')
        .all()
        .map((column) => String(column.name)),
    )
    if (!columns.has('email')) {
      this.db.exec('ALTER TABLE minimo_users ADD COLUMN email TEXT')
    }
    if (!columns.has('password_hash')) {
      this.db.exec(
        'ALTER TABLE minimo_users ADD COLUMN password_hash TEXT',
      )
    }
    if (!columns.has('email_verified_at')) {
      this.db.exec(
        'ALTER TABLE minimo_users ADD COLUMN email_verified_at INTEGER',
      )
    }
    if (!columns.has('display_name')) {
      this.db.exec(
        'ALTER TABLE minimo_users ADD COLUMN display_name TEXT',
      )
    }
    if (!columns.has('last_seen_at')) {
      this.db.exec(
        'ALTER TABLE minimo_users ADD COLUMN last_seen_at INTEGER',
      )
    }
  }

  tableExists(name) {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM sqlite_master
           WHERE type = 'table' AND name = ?`,
        )
        .get(name),
    )
  }

  ensurePlatformAccountSchema() {
    const columns = new Set(
      this.db
        .prepare('PRAGMA table_info(platform_accounts)')
        .all()
        .map((column) => String(column.name)),
    )
    const foreignKeys = this.db
      .prepare('PRAGMA foreign_key_list(platform_accounts)')
      .all()
    const hasUserCascade = foreignKeys.some(
      (key) =>
        key.table === 'minimo_users' &&
        key.from === 'user_id' &&
        String(key.on_delete).toUpperCase() === 'CASCADE',
    )
    const uniqueIndexes = this.db
      .prepare('PRAGMA index_list(platform_accounts)')
      .all()
      .filter((index) => Number(index.unique) === 1)
    const hasGlobalUnique = uniqueIndexes.some((index) => {
      const indexColumns = this.db
        .prepare(`PRAGMA index_info("${String(index.name)}")`)
        .all()
        .map((column) => String(column.name))
      return (
        indexColumns.length === 2 &&
        indexColumns[0] === 'platform' &&
        indexColumns[1] === 'platform_user_id'
      )
    })
    const hasLegacyMemberships = this.tableExists('platform_memberships')
    const needsMigration =
      hasGlobalUnique ||
      !hasUserCascade ||
      !columns.has('membership_status')

    if (!needsMigration) {
      if (hasLegacyMemberships) {
        this.db.exec('DROP TABLE platform_memberships')
      }
      return
    }

    let membershipSelect
    if (columns.has('membership_status')) {
      membershipSelect = `
        a.membership_status, a.membership_tier, a.membership_level,
        a.membership_year, a.membership_expires_at, a.membership_verified_at`
    } else if (hasLegacyMemberships) {
      membershipSelect = `
        COALESCE(m.membership_status, 'unknown'), m.membership_tier,
        m.membership_level, COALESCE(m.membership_year, 0),
        m.expires_at, m.verified_at`
    } else {
      membershipSelect = `
        'unknown', NULL, NULL, 0, NULL, NULL`
    }
    const membershipJoin = hasLegacyMemberships
      ? 'LEFT JOIN platform_memberships m ON m.platform_account_id = a.id'
      : ''

    this.db.exec('PRAGMA foreign_keys = OFF')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.exec(`
        CREATE TABLE platform_accounts_new (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          platform TEXT NOT NULL,
          platform_user_id TEXT NOT NULL,
          nickname TEXT NOT NULL DEFAULT '',
          avatar_url TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active',
          created_at INTEGER NOT NULL,
          last_verified_at INTEGER,
          membership_status TEXT NOT NULL DEFAULT 'unknown',
          membership_tier TEXT,
          membership_level INTEGER,
          membership_year INTEGER NOT NULL DEFAULT 0,
          membership_expires_at INTEGER,
          membership_verified_at INTEGER,
          UNIQUE(user_id, platform),
          FOREIGN KEY (user_id) REFERENCES minimo_users(id) ON DELETE CASCADE
        );
        INSERT INTO platform_accounts_new
          (id, user_id, platform, platform_user_id, nickname, avatar_url,
           status, created_at, last_verified_at, membership_status,
           membership_tier, membership_level, membership_year,
           membership_expires_at, membership_verified_at)
        SELECT a.id, a.user_id, a.platform, a.platform_user_id, a.nickname,
               a.avatar_url, a.status, a.created_at, a.last_verified_at,
               ${membershipSelect}
        FROM platform_accounts a
        ${membershipJoin}
        WHERE a.user_id IN (SELECT id FROM minimo_users);
        DROP TABLE platform_accounts;
        ALTER TABLE platform_accounts_new RENAME TO platform_accounts;
      `)
      if (hasLegacyMemberships) {
        this.db.exec('DROP TABLE platform_memberships')
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON')
    }
  }

  migrateLegacyEmailTables() {
    const hasLoginCodes = this.tableExists('email_login_codes')
    const hasVerification = this.tableExists('email_verification_tokens')
    const hasPasswordReset = this.tableExists('password_reset_tokens')
    if (!hasLoginCodes && !hasVerification && !hasPasswordReset) return

    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (hasLoginCodes) {
        const rows = this.db
          .prepare('SELECT * FROM email_login_codes')
          .all()
        const upsert = this.db.prepare(
          `INSERT INTO email_tokens
            (token_hash, user_id, email, purpose, encrypted_code, iv,
             auth_tag, key_version, expires_at, attempts, used_at, created_at)
           VALUES (?, NULL, ?, 'email_code', ?, ?, ?, ?, ?, ?, NULL, ?)
           ON CONFLICT(token_hash) DO UPDATE SET
             email = excluded.email,
             purpose = 'email_code',
             encrypted_code = excluded.encrypted_code,
             iv = excluded.iv,
             auth_tag = excluded.auth_tag,
             key_version = excluded.key_version,
             expires_at = excluded.expires_at,
             attempts = excluded.attempts,
             created_at = excluded.created_at`,
        )
        for (const row of rows) {
          upsert.run(
            hashToken(`email-code:${row.email}`),
            row.email,
            row.encrypted_code,
            row.iv,
            row.auth_tag,
            row.key_version,
            row.expires_at,
            row.attempts,
            row.created_at,
          )
        }
      }

      if (hasVerification) {
        const rows = this.db
          .prepare('SELECT * FROM email_verification_tokens')
          .all()
        const insert = this.db.prepare(
          `INSERT OR IGNORE INTO email_tokens
            (token_hash, user_id, email, purpose, expires_at, used_at,
             created_at)
           VALUES (?, ?, ?, 'verify_email', ?, ?, ?)`,
        )
        for (const row of rows) {
          insert.run(
            row.token_hash,
            row.user_id,
            row.email,
            row.expires_at,
            row.used_at,
            row.created_at,
          )
        }
      }

      if (hasPasswordReset) {
        const rows = this.db
          .prepare(
            `SELECT p.*, u.email
             FROM password_reset_tokens p
             JOIN minimo_users u ON u.id = p.user_id`,
          )
          .all()
        const insert = this.db.prepare(
          `INSERT OR IGNORE INTO email_tokens
            (token_hash, user_id, email, purpose, expires_at, used_at,
             created_at)
           VALUES (?, ?, ?, 'password_reset', ?, ?, ?)`,
        )
        for (const row of rows) {
          insert.run(
            row.token_hash,
            row.user_id,
            row.email,
            row.expires_at,
            row.used_at,
            row.created_at,
          )
        }
      }

      if (hasLoginCodes) this.db.exec('DROP TABLE email_login_codes')
      if (hasVerification) {
        this.db.exec('DROP TABLE email_verification_tokens')
      }
      if (hasPasswordReset) {
        this.db.exec('DROP TABLE password_reset_tokens')
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  createAnonymousSession() {
    const userId = crypto.randomUUID()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO minimo_users
          (id, type, created_at, last_seen_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(userId, 'anonymous', now, now)
    return this.createSessionForUser(userId)
  }

  createSessionForUser(userId) {
    const user = this.db
      .prepare(
        `SELECT id, type, email, email_verified_at, display_name
         FROM minimo_users WHERE id = ?`,
      )
      .get(userId)
    if (!user) {
      throw new AppError('MINIMO_USER_NOT_FOUND', 'Minimo 用户不存在', 404)
    }
    const sessionId = crypto.randomUUID()
    const token = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    const expiresAt = now + SESSION_TTL_MS
    this.db
      .prepare(
        `INSERT INTO minimo_sessions
          (id, user_id, token_hash, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(sessionId, userId, hashToken(token), now, expiresAt)
    return {
      token,
      expiresAt,
      user: safeUser(user),
    }
  }

  async registerEmail({
    email: rawEmail,
    password: rawPassword,
    code: rawCode,
    userId,
  }) {
    const email = normalizeEmail(rawEmail)
    const password = validatePassword(rawPassword)
    const code = String(rawCode || '').trim()
    const passwordHash = await hashPassword(password)
    const existing = this.db
      .prepare('SELECT id FROM minimo_users WHERE email = ?')
      .get(email)
    if (existing) {
      throw new AppError(
        'EMAIL_ALREADY_REGISTERED',
        '该邮箱已经注册',
        409,
      )
    }
    if (!/^\d{4}$/.test(code)) {
      throw new AppError(
        'EMAIL_CODE_REQUIRED',
        '请输入 4 位邮箱验证码',
        400,
      )
    }
    if (
      process.env.NODE_ENV === 'production' &&
      !this.emailSender.configured
    ) {
      throw new AppError(
        'EMAIL_SEND_NOT_CONFIGURED',
        '邮件验证服务尚未配置',
        503,
      )
    }
    this.verifyEmailCode(email, code)

    const current = userId
      ? this.db
          .prepare('SELECT * FROM minimo_users WHERE id = ?')
          .get(userId)
      : null
    let targetUserId = userId
    if (!current || current.type !== 'anonymous') {
      targetUserId = crypto.randomUUID()
      this.db
        .prepare(
          `INSERT INTO minimo_users
            (id, type, email, email_verified_at, password_hash,
             display_name, created_at, last_seen_at)
           VALUES (?, 'registered', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          targetUserId,
          email,
          Date.now(),
          passwordHash,
          email.split('@')[0],
          Date.now(),
          Date.now(),
        )
    } else {
      this.db
        .prepare(
          `UPDATE minimo_users
           SET type = 'registered', email = ?, email_verified_at = ?,
               password_hash = ?, display_name = ?, last_seen_at = ?
           WHERE id = ?`,
        )
        .run(
          email,
          Date.now(),
          passwordHash,
          email.split('@')[0],
          Date.now(),
          targetUserId,
        )
      this.db
        .prepare(
          `UPDATE platform_credentials SET expires_at = NULL
           WHERE platform_account_id IN (
             SELECT id FROM platform_accounts WHERE user_id = ?
           )`,
        )
        .run(targetUserId)
    }
    this.db
      .prepare(
        `DELETE FROM email_tokens
         WHERE email = ? AND purpose = 'email_code'`,
      )
      .run(email)
    const session = this.createSessionForUser(targetUserId)
    return {
      ...session,
      verification: {
        required: false,
        sent: false,
        verified: true,
        expiresAt: null,
      },
    }
  }

  async loginEmail({
    email: rawEmail,
    password: rawPassword,
    userId,
  }) {
    const email = normalizeEmail(rawEmail)
    const password = String(rawPassword || '')
    const user = this.db
      .prepare(
        `SELECT * FROM minimo_users
         WHERE email = ? AND type = 'registered'`,
      )
      .get(email)
    const passwordValid = await verifyPassword(
      password,
      user?.password_hash || DUMMY_PASSWORD_HASH,
    )
    if (!user || !passwordValid) {
      throw new AppError(
        'INVALID_CREDENTIALS',
        '邮箱或密码不正确',
        401,
      )
    }

    if (userId && userId !== user.id) {
      this.migrateAnonymousPlatformAccounts(userId, user.id)
    }
    return this.createSessionForUser(user.id)
  }

  migrateAnonymousPlatformAccounts(sourceUserId, targetUserId) {
    if (!sourceUserId || !targetUserId || sourceUserId === targetUserId) {
      return { migrated: 0 }
    }
    const sourceUser = this.db
      .prepare('SELECT type FROM minimo_users WHERE id = ?')
      .get(sourceUserId)
    const targetUser = this.db
      .prepare(
        `SELECT type FROM minimo_users
         WHERE id = ? AND type = 'registered'`,
      )
      .get(targetUserId)
    if (sourceUser?.type !== 'anonymous' || !targetUser) {
      return { migrated: 0 }
    }

    const accounts = this.db
      .prepare(
        `SELECT * FROM platform_accounts
         WHERE user_id = ? AND status = 'active'`,
      )
      .all(sourceUserId)
    let migrated = 0

    for (const account of accounts) {
      const existing = this.db
        .prepare(
          `SELECT id FROM platform_accounts
           WHERE user_id = ? AND platform = ?`,
        )
        .get(targetUserId, account.platform)
      if (existing) continue

      try {
        const cookie = this.getPlatformCookie(
          sourceUserId,
          account.platform,
        )
        if (!cookie) continue
        const credential = this.db
          .prepare(
            `SELECT expires_at FROM platform_credentials
             WHERE platform_account_id = ?`,
          )
          .get(account.id)
        const membership = this.getMembership(account.id)

        this.savePlatformAccount(targetUserId, {
          platform: account.platform,
          platformUserId: account.platform_user_id,
          nickname: account.nickname,
          avatarUrl: account.avatar_url,
          cookie,
          expiresAt: credential?.expires_at || null,
          membership: safeMembership(membership),
        })
        this.db
          .prepare('DELETE FROM platform_accounts WHERE id = ?')
          .run(account.id)
        migrated += 1
      } catch {
        // A single unreadable credential must not block Minimo login.
      }
    }

    return { migrated }
  }

  async issueEmailCode(rawEmail, purpose = 'login') {
    const email = normalizeEmail(rawEmail)
    const now = Date.now()
    const existing = this.db
      .prepare(
        `SELECT created_at FROM email_tokens
         WHERE email = ? AND purpose = 'email_code'`,
      )
      .get(email)
    if (
      existing &&
      now - Number(existing.created_at) < EMAIL_LOGIN_CODE_COOLDOWN_MS
    ) {
      throw new AppError(
        'EMAIL_CODE_COOLDOWN',
        '验证码发送过于频繁，请稍后再试',
        429,
      )
    }

    const code = String(crypto.randomInt(1000, 10000))
    const expiresAt = now + EMAIL_LOGIN_CODE_TTL_MS
    const encrypted = this.vault.encrypt(
      code,
      `email-login-code|${email}`,
    )
    const tokenHash = hashToken(`email-code:${email}`)
    this.db
      .prepare(
        `INSERT INTO email_tokens
          (token_hash, user_id, email, purpose, encrypted_code, iv,
           auth_tag, key_version, expires_at, attempts, used_at, created_at)
         VALUES (?, NULL, ?, 'email_code', ?, ?, ?, ?, ?, 0, NULL, ?)
         ON CONFLICT(token_hash) DO UPDATE SET
           user_id = NULL,
           email = excluded.email,
           purpose = 'email_code',
           encrypted_code = excluded.encrypted_code,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           key_version = excluded.key_version,
           expires_at = excluded.expires_at,
           attempts = 0,
           used_at = NULL,
           created_at = excluded.created_at`,
      )
      .run(
        tokenHash,
        email,
        encrypted.encryptedPayload,
        encrypted.iv,
        encrypted.authTag,
        encrypted.keyVersion,
        expiresAt,
        now,
      )

    let sent = false
    let deliveryError = null
    if (this.emailSender.configured) {
      try {
        const senderMethod =
          purpose === 'register'
            ? 'sendRegistrationCode'
            : 'sendLoginCode'
        if (typeof this.emailSender[senderMethod] !== 'function') {
          throw new Error('Email code sender is unavailable')
        }
        await this.emailSender[senderMethod]({
          to: email,
          code,
          expiresAt,
        })
        sent = true
      } catch {
        deliveryError = '验证码邮件发送失败，请稍后重试'
      }
    }

    return {
      accepted: true,
      expiresAt,
      sent,
      ...(deliveryError ? { deliveryError } : {}),
      ...(process.env.NODE_ENV !== 'production' && !sent
        ? { devCode: code }
        : {}),
    }
  }

  async requestEmailLoginCode(rawEmail) {
    return this.issueEmailCode(rawEmail, 'login')
  }

  async requestRegistrationCode(rawEmail) {
    const email = normalizeEmail(rawEmail)
    const existing = this.db
      .prepare(
        `SELECT id FROM minimo_users
         WHERE email = ? AND type = 'registered'`,
      )
      .get(email)
    if (existing) {
      throw new AppError(
        'EMAIL_ALREADY_REGISTERED',
        '该邮箱已经注册，请直接登录',
        409,
      )
    }
    return this.issueEmailCode(email, 'register')
  }

  verifyEmailCode(rawEmail, rawCode) {
    const email = normalizeEmail(rawEmail)
    const code = String(rawCode || '').trim()
    const now = Date.now()
    const tokenHash = hashToken(`email-code:${email}`)
    const row = this.db
      .prepare(
        `SELECT * FROM email_tokens
         WHERE token_hash = ? AND purpose = 'email_code'`,
      )
      .get(tokenHash)
    if (!row || Number(row.expires_at) <= now) {
      if (row) {
        this.db
          .prepare('DELETE FROM email_tokens WHERE token_hash = ?')
          .run(tokenHash)
      }
      throw new AppError(
        'EMAIL_CODE_EXPIRED',
        '验证码已过期，请重新获取',
        400,
      )
    }

    let expectedCode
    try {
      expectedCode = this.vault.decrypt(
        {
          encryptedPayload: row.encrypted_code,
          iv: row.iv,
          authTag: row.auth_tag,
        },
        `email-login-code|${email}`,
      )
    } catch {
      this.db
        .prepare('DELETE FROM email_tokens WHERE token_hash = ?')
        .run(tokenHash)
      throw new AppError(
        'EMAIL_CODE_INVALID',
        '验证码不正确或已过期',
        400,
      )
    }

    const provided = Buffer.from(code)
    const expected = Buffer.from(String(expectedCode))
    const matches =
      provided.length === expected.length &&
      timingSafeEqual(provided, expected)
    if (!matches) {
      const attempts = Number(row.attempts || 0) + 1
      if (attempts >= EMAIL_LOGIN_CODE_MAX_ATTEMPTS) {
        this.db
          .prepare('DELETE FROM email_tokens WHERE token_hash = ?')
          .run(tokenHash)
      } else {
        this.db
          .prepare(
            `UPDATE email_tokens
             SET attempts = ?
             WHERE token_hash = ?`,
          )
          .run(attempts, tokenHash)
      }
      throw new AppError(
        'EMAIL_CODE_INVALID',
        '验证码不正确或已过期',
        400,
      )
    }

    return email
  }

  async loginWithEmailCode({
    email: rawEmail,
    code: rawCode,
    userId,
  }) {
    const email = this.verifyEmailCode(rawEmail, rawCode)
    this.db
      .prepare(
        `DELETE FROM email_tokens
         WHERE email = ? AND purpose = 'email_code'`,
      )
      .run(email)
    const now = Date.now()

    const existing = this.db
      .prepare(
        `SELECT * FROM minimo_users
         WHERE email = ? AND type = 'registered'`,
      )
      .get(email)
    const current = userId
      ? this.db
          .prepare('SELECT * FROM minimo_users WHERE id = ?')
          .get(userId)
      : null
    let targetUserId

    if (existing) {
      targetUserId = existing.id
      this.db
        .prepare(
          `UPDATE minimo_users
           SET email_verified_at = COALESCE(email_verified_at, ?),
               last_seen_at = ?
           WHERE id = ?`,
        )
        .run(now, now, targetUserId)
      if (userId && userId !== targetUserId) {
        this.migrateAnonymousPlatformAccounts(userId, targetUserId)
      }
    } else if (current?.type === 'anonymous') {
      targetUserId = current.id
      this.db
        .prepare(
          `UPDATE minimo_users
           SET type = 'registered',
               email = ?,
               email_verified_at = ?,
               password_hash = NULL,
               display_name = ?,
               last_seen_at = ?
           WHERE id = ?`,
        )
        .run(
          email,
          now,
          current.display_name || email.split('@')[0],
          now,
          targetUserId,
        )
      this.db
        .prepare(
          `UPDATE platform_credentials SET expires_at = NULL
           WHERE platform_account_id IN (
             SELECT id FROM platform_accounts WHERE user_id = ?
           )`,
        )
        .run(targetUserId)
    } else {
      targetUserId = crypto.randomUUID()
      this.db
        .prepare(
          `INSERT INTO minimo_users
            (id, type, email, email_verified_at, password_hash,
             display_name, created_at, last_seen_at)
           VALUES (?, 'registered', ?, ?, NULL, ?, ?, ?)`,
        )
        .run(
          targetUserId,
          email,
          now,
          email.split('@')[0],
          now,
          now,
        )
    }

    return {
      ...this.createSessionForUser(targetUserId),
      isNewAccount: !existing,
    }
  }

  updateDisplayName(userId, rawDisplayName) {
    this.requireRegistered(userId)
    const displayName = String(rawDisplayName || '')
      .trim()
      .replace(/\s+/g, ' ')
    const length = [...displayName].length
    if (length < 1 || length > 24) {
      throw new AppError(
        'INVALID_DISPLAY_NAME',
        '昵称长度需要为 1 至 24 个字符',
        400,
      )
    }
    this.db
      .prepare(
        `UPDATE minimo_users
         SET display_name = ?, last_seen_at = ?
         WHERE id = ? AND type = 'registered'`,
      )
      .run(displayName, Date.now(), userId)
    return safeUser(
      this.db
        .prepare(
          `SELECT id, type, email, email_verified_at, display_name
           FROM minimo_users WHERE id = ?`,
        )
        .get(userId),
    )
  }

  async issueEmailVerification(userId, email) {
    const token = crypto.randomBytes(32).toString('base64url')
    const now = Date.now()
    const expiresAt = now + EMAIL_VERIFICATION_TTL_MS
    this.db
      .prepare(
        `DELETE FROM email_tokens
         WHERE user_id = ? AND purpose = 'verify_email'
           AND used_at IS NULL`,
      )
      .run(userId)
    this.db
      .prepare(
        `INSERT INTO email_tokens
          (token_hash, user_id, email, purpose, expires_at, created_at)
         VALUES (?, ?, ?, 'verify_email', ?, ?)`,
      )
      .run(hashToken(token), userId, email, expiresAt, now)

    const frontendBase = getFrontendBaseUrl()
    const verificationUrl =
      `${frontendBase}/#/account?verify=${encodeURIComponent(token)}`
    let sent = false
    let deliveryError = null
    if (this.emailSender.configured) {
      try {
        await this.emailSender.sendVerification({
          to: email,
          verificationUrl,
          expiresAt,
        })
        sent = true
      } catch {
        deliveryError = '验证邮件发送失败，请稍后重新发送'
      }
    }
    return {
      required: true,
      sent,
      expiresAt,
      ...(deliveryError ? { deliveryError } : {}),
      ...(process.env.NODE_ENV === 'production'
        ? {}
        : { devToken: token, verificationUrl }),
    }
  }

  async resendEmailVerification(userId) {
    const user = this.db
      .prepare(
        `SELECT id, type, email, email_verified_at
         FROM minimo_users WHERE id = ?`,
      )
      .get(userId)
    if (!user || user.type !== 'registered' || !user.email) {
      throw new AppError(
        'REGISTERED_ACCOUNT_REQUIRED',
        '需要登录 Minimo 邮箱账户',
        401,
      )
    }
    if (user.email_verified_at) {
      return {
        required: false,
        sent: false,
        alreadyVerified: true,
        expiresAt: null,
      }
    }
    return this.issueEmailVerification(user.id, user.email)
  }

  verifyEmail(token) {
    const safeToken = String(token || '').trim()
    if (!safeToken) {
      throw new AppError('INVALID_EMAIL_TOKEN', '验证令牌不能为空', 400)
    }
    const now = Date.now()
    const row = this.db
      .prepare(
        `SELECT * FROM email_tokens
         WHERE token_hash = ? AND purpose = 'verify_email'
           AND used_at IS NULL AND expires_at > ?`,
      )
      .get(hashToken(safeToken), now)
    if (!row) {
      throw new AppError(
        'EMAIL_TOKEN_EXPIRED',
        '邮箱验证链接无效或已过期',
        400,
      )
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(
          `UPDATE minimo_users
           SET email_verified_at = ?
           WHERE id = ? AND email = ?`,
        )
        .run(now, row.user_id, row.email)
      this.db
        .prepare(
          `UPDATE email_tokens
           SET used_at = ? WHERE token_hash = ?`,
        )
        .run(now, row.token_hash)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.createSessionForUser(row.user_id)
  }

  async requestPasswordReset(rawEmail) {
    const email = normalizeEmail(rawEmail)
    const now = Date.now()
    const expiresAt = now + PASSWORD_RESET_TTL_MS
    const user = this.db
      .prepare(
        `SELECT id, email FROM minimo_users
         WHERE email = ? AND type = 'registered'`,
      )
      .get(email)

    if (!user) {
      return {
        accepted: true,
        expiresAt,
      }
    }

    const token = crypto.randomBytes(32).toString('base64url')
    this.db
      .prepare(
        `DELETE FROM email_tokens
         WHERE user_id = ? AND purpose = 'password_reset'
           AND used_at IS NULL`,
      )
      .run(user.id)
    this.db
      .prepare(
        `INSERT INTO email_tokens
          (token_hash, user_id, email, purpose, expires_at, created_at)
         VALUES (?, ?, ?, 'password_reset', ?, ?)`,
      )
      .run(hashToken(token), user.id, user.email, expiresAt, now)

    const resetUrl =
      `${getFrontendBaseUrl()}/#/account?reset=${encodeURIComponent(token)}`
    let sent = false
    let deliveryError = null
    if (this.emailSender.configured) {
      try {
        if (typeof this.emailSender.sendPasswordReset !== 'function') {
          throw new Error('Password reset email sender is unavailable')
        }
        await this.emailSender.sendPasswordReset({
          to: user.email,
          resetUrl,
          expiresAt,
        })
        sent = true
      } catch {
        deliveryError = '重置邮件发送失败，请稍后重试'
      }
    }

    return {
      accepted: true,
      expiresAt,
      ...(process.env.NODE_ENV === 'production'
        ? {}
        : {
            sent,
            devToken: token,
            resetUrl,
            ...(deliveryError ? { deliveryError } : {}),
          }),
    }
  }

  async resetPassword(token, rawPassword) {
    const safeToken = String(token || '').trim()
    const password = validatePassword(rawPassword)
    if (!safeToken) {
      throw new AppError(
        'PASSWORD_RESET_TOKEN_REQUIRED',
        '重置令牌不能为空',
        400,
      )
    }
    const now = Date.now()
    const row = this.db
      .prepare(
        `SELECT * FROM email_tokens
         WHERE token_hash = ? AND purpose = 'password_reset'
           AND used_at IS NULL AND expires_at > ?`,
      )
      .get(hashToken(safeToken), now)
    if (!row) {
      throw new AppError(
        'PASSWORD_RESET_TOKEN_EXPIRED',
        '密码重置链接无效或已过期',
        400,
      )
    }

    const passwordHash = await hashPassword(password)
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db
        .prepare(
          `UPDATE minimo_users
           SET password_hash = ?,
               email_verified_at = COALESCE(email_verified_at, ?)
           WHERE id = ?`,
        )
        .run(passwordHash, now, row.user_id)
      this.db
        .prepare(
          `UPDATE email_tokens
           SET used_at = ?
           WHERE user_id = ? AND purpose = 'password_reset'
             AND used_at IS NULL`,
        )
        .run(now, row.user_id)
      this.db
        .prepare(
          `UPDATE minimo_sessions
           SET revoked_at = ?
           WHERE user_id = ? AND revoked_at IS NULL`,
        )
        .run(now, row.user_id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }

    return this.createSessionForUser(row.user_id)
  }

  resolveSession(token) {
    if (!token) return null
    const row = this.db
      .prepare(
        `SELECT u.id, u.type, u.email, u.email_verified_at,
                u.display_name, u.last_seen_at, s.expires_at
         FROM minimo_sessions s
         JOIN minimo_users u ON u.id = s.user_id
         WHERE s.token_hash = ?
           AND s.revoked_at IS NULL
           AND s.expires_at > ?`,
      )
      .get(hashToken(token), Date.now())
    if (
      row &&
      (!row.last_seen_at ||
        Date.now() - Number(row.last_seen_at) > 60 * 60 * 1000)
    ) {
      this.db
        .prepare(
          'UPDATE minimo_users SET last_seen_at = ? WHERE id = ?',
        )
        .run(Date.now(), row.id)
    }
    return row
      ? {
          user: safeUser(row),
          expiresAt: Number(row.expires_at),
        }
      : null
  }

  revokeSession(token) {
    if (!token) return
    this.db
      .prepare(
        `UPDATE minimo_sessions
         SET revoked_at = ?
         WHERE token_hash = ? AND revoked_at IS NULL`,
      )
      .run(Date.now(), hashToken(token))
  }

  requireUser(userId) {
    if (!userId) {
      throw new AppError(
        'MINIMO_SESSION_REQUIRED',
        '需要 Minimo 匿名会话',
        401,
      )
    }
  }

  async createQQQr(userId, type = 'qq') {
    this.requireUser(userId)
    const provider = this.service.getProvider('qq')
    this.db
      .prepare(
        `UPDATE qr_login_sessions
         SET status = 'cancelled'
         WHERE user_id = ? AND platform = 'qq' AND status IN ('waiting', 'scanned')`,
      )
      .run(userId)

    const created = await provider.getQrKey({ type })
    const qr = await provider.createQr({ key: created.key })
    const loginId = crypto.randomBytes(24).toString('base64url')
    const now = Date.now()
    const expiresAt = now + QR_TTL_MS
    this.db
      .prepare(
        `INSERT INTO qr_login_sessions
          (login_id_hash, user_id, platform, provider_key, type, status, expires_at, created_at)
         VALUES (?, ?, 'qq', ?, ?, 'waiting', ?, ?)`,
      )
      .run(
        hashToken(loginId),
        userId,
        created.key,
        created.type || type,
        expiresAt,
        now,
      )
    return {
      loginId,
      type: created.type || type,
      qrImage: qr.qrImage,
      expiresAt,
    }
  }

  findQr(loginId, userId) {
    this.requireUser(userId)
    const row = this.db
      .prepare(
        `SELECT * FROM qr_login_sessions
         WHERE login_id_hash = ? AND user_id = ? AND platform = 'qq'`,
      )
      .get(hashToken(loginId), userId)
    if (!row) {
      throw new AppError('QR_SESSION_NOT_FOUND', '二维码会话不存在', 404)
    }
    return row
  }

  async getQQQrStatus(loginId, userId) {
    const row = this.findQr(loginId, userId)
    const now = Date.now()
    if (['success', 'expired', 'cancelled', 'error'].includes(row.status)) {
      return this.qqStatusResponse(row.status, row)
    }
    if (Number(row.expires_at) <= now) {
      this.db
        .prepare(
          `UPDATE qr_login_sessions SET status = 'expired'
           WHERE login_id_hash = ?`,
        )
        .run(row.login_id_hash)
      return { status: 'expired', message: '二维码已过期' }
    }

    const provider = this.service.getProvider('qq')
    const result = await provider.checkQr({ key: row.provider_key })
    const code = Number(result.code)
    if (code === 801) {
      return { status: 'waiting', message: result.message || '等待扫码' }
    }
    if (code === 802) {
      this.db
        .prepare(
          `UPDATE qr_login_sessions SET status = 'scanned'
           WHERE login_id_hash = ?`,
        )
        .run(row.login_id_hash)
      return { status: 'scanned', message: result.message || '已扫码，请确认' }
    }
    if (code === 800 || code === 803 || code >= 500) {
      const status = code === 800 ? 'expired' : code === 803 ? 'cancelled' : 'error'
      this.db
        .prepare(
          `UPDATE qr_login_sessions SET status = ?
           WHERE login_id_hash = ?`,
        )
        .run(status, row.login_id_hash)
      return {
        status,
        message: result.message || result.reason || 'QQ 登录失败',
      }
    }
    if (code !== 200 || !result.cookie) {
      throw new AppError('QQ_QR_LOGIN_FAILED', 'QQ 登录未返回有效凭证', 502)
    }

    const session = await provider.getSession({ cookie: result.cookie })
    if (!session.loggedIn || !session.accountId) {
      throw new AppError('QQ_CREDENTIAL_INVALID', 'QQ 登录凭证验证失败', 401)
    }

    const account = this.saveQQAccount(userId, {
      platformUserId: String(session.accountId),
      nickname: String(session.profile?.nickname || result.profile?.nickname || ''),
      avatarUrl: String(session.profile?.avatarUrl || result.profile?.avatarUrl || ''),
      cookie: result.cookie,
      expiresAt: result.expiresAt || session.expiresAt || null,
      membership: session.membership,
    })
    this.db
      .prepare(
        `UPDATE qr_login_sessions SET status = 'success'
         WHERE login_id_hash = ?`,
      )
      .run(row.login_id_hash)
    return { status: 'success', account }
  }

  qqStatusResponse(status, row) {
    const account =
      status === 'success'
        ? (() => {
            const accountRow = this.db
              .prepare(
                `SELECT * FROM platform_accounts
                 WHERE user_id = ? AND platform = 'qq'`,
              )
              .get(row.user_id)
            return safeAccount(
              accountRow,
              accountRow
                ? this.getMembership(accountRow.id)
                : null,
            )
          })()
        : null
    return {
      status,
      message:
        status === 'success'
          ? 'QQ 音乐连接成功'
          : status === 'expired'
            ? '二维码已过期'
            : status === 'cancelled'
              ? '登录已取消'
              : 'QQ 登录失败',
      account,
    }
  }

  saveQQAccount(userId, {
    platformUserId,
    nickname,
    avatarUrl,
    cookie,
    expiresAt,
    membership,
  }) {
    return this.savePlatformAccount(userId, {
      platform: 'qq',
      platformUserId,
      nickname,
      avatarUrl,
      cookie,
      expiresAt,
      membership,
    })
  }

  savePlatformAccount(userId, {
    platform,
    platformUserId,
    nickname,
    avatarUrl,
    cookie,
    expiresAt,
    membership,
  }) {
    this.requireUser(userId)
    const normalizedPlatform = String(platform || '').trim()
    if (!['netease', 'qq', 'kugou'].includes(normalizedPlatform)) {
      throw new AppError(
        'INVALID_PLATFORM',
        '不支持的平台凭证',
        400,
      )
    }
    const externalId = String(platformUserId || '').trim()
    if (!externalId || !cookie) {
      throw new AppError(
        'INVALID_PLATFORM_SESSION',
        '平台登录凭证不完整',
        400,
      )
    }
    const user = this.db
      .prepare('SELECT type FROM minimo_users WHERE id = ?')
      .get(userId)
    const now = Date.now()
    const credentialExpiresAt =
      user?.type === 'anonymous'
        ? Math.min(
            Number(expiresAt) > now
              ? Number(expiresAt)
              : now + ANONYMOUS_PLATFORM_TTL_MS,
            now + ANONYMOUS_PLATFORM_TTL_MS,
          )
        : Number(expiresAt) > now
          ? Number(expiresAt)
          : null

    const existingForUser = this.db
      .prepare(
        `SELECT * FROM platform_accounts
         WHERE user_id = ? AND platform = ?`,
      )
      .get(userId, normalizedPlatform)
    const accountId = existingForUser?.id || crypto.randomUUID()
    if (existingForUser) {
      this.db
        .prepare(
          `UPDATE platform_accounts
           SET platform_user_id = ?, nickname = ?, avatar_url = ?,
               status = 'active', last_verified_at = ?
           WHERE id = ?`,
        )
        .run(platformUserId, nickname, avatarUrl, now, accountId)
    } else {
      this.db
        .prepare(
          `INSERT INTO platform_accounts
            (id, user_id, platform, platform_user_id, nickname, avatar_url, status, created_at, last_verified_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          accountId,
          userId,
          normalizedPlatform,
          platformUserId,
          nickname,
          avatarUrl,
          now,
          now,
        )
    }
    const encrypted = this.vault.encrypt(
      cookie,
      `${userId}|${normalizedPlatform}|${platformUserId}`,
    )
    this.db
      .prepare(
        `INSERT INTO platform_credentials
          (platform_account_id, encrypted_payload, iv, auth_tag, key_version, expires_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(platform_account_id) DO UPDATE SET
           encrypted_payload = excluded.encrypted_payload,
           iv = excluded.iv,
           auth_tag = excluded.auth_tag,
           key_version = excluded.key_version,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      )
      .run(
        accountId,
        encrypted.encryptedPayload,
        encrypted.iv,
        encrypted.authTag,
        encrypted.keyVersion,
        credentialExpiresAt,
        now,
      )
    this.saveMembership(accountId, membership)
    return safeAccount(
      this.db
        .prepare('SELECT * FROM platform_accounts WHERE id = ?')
        .get(accountId),
      this.getMembership(accountId),
    )
  }

  saveMembership(platformAccountId, membership) {
    const value = membership || {
      status: 'unknown',
      tier: null,
      level: null,
      year: false,
      expiresAt: null,
    }
    const normalizedStatus = ['vip', 'non-vip', 'unknown'].includes(
      value.status,
    )
      ? value.status
      : 'unknown'
    const normalizedTier = ['vip', 'svip'].includes(value.tier)
      ? value.tier
      : null
    this.db
      .prepare(
        `UPDATE platform_accounts
         SET membership_status = ?,
             membership_tier = ?,
             membership_level = ?,
             membership_year = ?,
             membership_expires_at = ?,
             membership_verified_at = ?
         WHERE id = ?`,
      )
      .run(
        normalizedStatus,
        normalizedTier,
        Number(value.level) || null,
        value.year ? 1 : 0,
        Number(value.expiresAt) || null,
        Number(value.verifiedAt) || Date.now(),
        platformAccountId,
      )
  }

  getMembership(platformAccountId) {
    return this.db
      .prepare(
        `SELECT membership_status, membership_tier, membership_level,
                membership_year, membership_expires_at,
                membership_verified_at
         FROM platform_accounts WHERE id = ?`,
      )
      .get(platformAccountId)
  }

  async refreshQQMembership(userId, row) {
    try {
      const cookie = this.getQQCookie(userId)
      if (!cookie) return
      const provider = this.service.getProvider('qq')
      const session = await provider.getSession({ cookie })
      if (session.loggedIn && session.membership) {
        this.saveMembership(row.id, session.membership)
      }
    } catch {
      // Keep the last verified membership when the upstream is unavailable.
    }
  }

  async getQQStatus(userId) {
    this.requireUser(userId)
    const row = this.db
      .prepare(
        `SELECT * FROM platform_accounts
         WHERE user_id = ? AND platform = 'qq' AND status = 'active'`,
      )
      .get(userId)
    if (row) {
      await this.refreshQQMembership(userId, row)
    }
    return {
      platform: 'qq',
      connected: Boolean(row),
      account: row
        ? safeAccount(row, this.getMembership(row.id))
        : null,
    }
  }

  getQQCookie(userId) {
    return this.getPlatformCookie(userId, 'qq')
  }

  getPlatformCookie(userId, platform) {
    if (!userId) return null
    const row = this.db
      .prepare(
        `SELECT a.platform_user_id, c.*
         FROM platform_accounts a
         JOIN platform_credentials c ON c.platform_account_id = a.id
         WHERE a.user_id = ? AND a.platform = ? AND a.status = 'active'`,
      )
      .get(userId, platform)
    if (!row) return null
    const user = this.db
      .prepare('SELECT type FROM minimo_users WHERE id = ?')
      .get(userId)
    if (!row.expires_at && user?.type === 'anonymous') {
      row.expires_at = Date.now() + ANONYMOUS_PLATFORM_TTL_MS
      this.db
        .prepare(
          `UPDATE platform_credentials SET expires_at = ?
           WHERE platform_account_id = (
             SELECT id FROM platform_accounts
             WHERE user_id = ? AND platform = ?
           )`,
        )
        .run(row.expires_at, userId, platform)
    }
    if (row.expires_at && Number(row.expires_at) <= Date.now()) {
      this.db
        .prepare(
          `UPDATE platform_accounts SET status = 'expired'
           WHERE user_id = ? AND platform = ?`,
        )
        .run(userId, platform)
      this.db
        .prepare(
          `DELETE FROM platform_credentials
           WHERE platform_account_id = (
             SELECT id FROM platform_accounts
             WHERE user_id = ? AND platform = ?
           )`,
        )
        .run(userId, platform)
      return null
    }
    return this.vault.decrypt(
      {
        encryptedPayload: row.encrypted_payload,
        iv: row.iv,
        authTag: row.auth_tag,
      },
      `${userId}|${platform}|${row.platform_user_id}`,
    )
  }

  requireRegistered(userId) {
    this.requireUser(userId)
    const user = this.db
      .prepare('SELECT type FROM minimo_users WHERE id = ?')
      .get(userId)
    if (!user || user.type !== 'registered') {
      throw new AppError(
        'REGISTERED_ACCOUNT_REQUIRED',
        '需要登录 Minimo 邮箱账户',
        401,
      )
    }
  }

  requireVerifiedRegistered(userId) {
    this.requireUser(userId)
    const user = this.db
      .prepare(
        `SELECT type, email_verified_at
         FROM minimo_users WHERE id = ?`,
      )
      .get(userId)
    if (!user || user.type !== 'registered') {
      throw new AppError(
        'REGISTERED_ACCOUNT_REQUIRED',
        '需要登录 Minimo 邮箱账户',
        401,
      )
    }
    if (!user.email_verified_at) {
      throw new AppError(
        'EMAIL_VERIFICATION_REQUIRED',
        '请先验证邮箱后再同步最近播放',
        403,
      )
    }
  }

  recordUserHistory(userId, track) {
    this.requireVerifiedRegistered(userId)
    const normalized = normalizeUserHistoryTrack(track)
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO user_history
          (user_id, platform, track_id, title, artists_json, album_json,
           cover_url, duration_ms, played_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, platform, track_id) DO UPDATE SET
           title = excluded.title,
           artists_json = excluded.artists_json,
           album_json = excluded.album_json,
           cover_url = excluded.cover_url,
           duration_ms = excluded.duration_ms,
           played_at = excluded.played_at`,
      )
      .run(
        userId,
        normalized.platform,
        normalized.id,
        normalized.title,
        JSON.stringify(normalized.artists),
        normalized.album
          ? JSON.stringify(normalized.album)
          : null,
        normalized.coverUrl,
        normalized.durationMs,
        now,
      )
    this.db
      .prepare(
        `DELETE FROM user_history
         WHERE user_id = ?
           AND (platform, track_id) NOT IN (
             SELECT platform, track_id
             FROM user_history
             WHERE user_id = ?
             ORDER BY played_at DESC
             LIMIT 200
           )`,
      )
      .run(userId, userId)
    return this.listUserHistory(userId, 1)[0] || null
  }

  mergeUserHistory(userId, tracks) {
    this.requireVerifiedRegistered(userId)
    const list = Array.isArray(tracks) ? tracks.slice(0, 200) : []
    const now = Date.now()
    const statement = this.db.prepare(
      `INSERT INTO user_history
        (user_id, platform, track_id, title, artists_json, album_json,
         cover_url, duration_ms, played_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, platform, track_id) DO UPDATE SET
         title = excluded.title,
         artists_json = excluded.artists_json,
         album_json = excluded.album_json,
         cover_url = excluded.cover_url,
         duration_ms = excluded.duration_ms,
         played_at = MAX(user_history.played_at, excluded.played_at)`,
    )
    this.db.exec('BEGIN IMMEDIATE')
    try {
      list.forEach((track, index) => {
        const normalized = normalizeUserHistoryTrack(track)
        statement.run(
          userId,
          normalized.platform,
          normalized.id,
          normalized.title,
          JSON.stringify(normalized.artists),
          normalized.album
            ? JSON.stringify(normalized.album)
            : null,
          normalized.coverUrl,
          normalized.durationMs,
          now - index,
        )
      })
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    return this.listUserHistory(userId, 200)
  }

  listUserHistory(userId, limit = 100) {
    this.requireVerifiedRegistered(userId)
    return this.db
      .prepare(
        `SELECT * FROM user_history
         WHERE user_id = ?
         ORDER BY played_at DESC
         LIMIT ?`,
      )
      .all(
        userId,
        Math.max(1, Math.min(Number(limit) || 100, 200)),
      )
      .map((row) => ({
        platform: String(row.platform),
        id: String(row.track_id),
        title: String(row.title),
        artists: JSON.parse(row.artists_json || '[]'),
        album: row.album_json
          ? JSON.parse(row.album_json)
          : null,
        coverUrl: String(row.cover_url || ''),
        durationMs: Number(row.duration_ms) || 0,
        playedAt: Number(row.played_at) || 0,
      }))
  }

  clearUserHistory(userId) {
    this.requireVerifiedRegistered(userId)
    this.db
      .prepare('DELETE FROM user_history WHERE user_id = ?')
      .run(userId)
    return { cleared: true }
  }

  deleteUserHistoryItem(userId, platform, trackId) {
    this.requireVerifiedRegistered(userId)
    const normalizedPlatform = String(platform || '').trim()
    const normalizedId = String(trackId || '').trim().slice(0, 128)
    if (!HISTORY_PLATFORMS.has(normalizedPlatform) || !normalizedId) {
      throw new AppError(
        'INVALID_TRACK',
        '播放记录参数无效',
        400,
      )
    }
    const result = this.db
      .prepare(
        `DELETE FROM user_history
         WHERE user_id = ? AND platform = ? AND track_id = ?`,
      )
      .run(userId, normalizedPlatform, normalizedId)
    return { deleted: Number(result.changes) > 0 }
  }

  requireUserPlaylist(userId, playlistId) {
    this.requireVerifiedRegistered(userId)
    const row = this.db
      .prepare(
        `SELECT * FROM user_playlists
         WHERE id = ? AND user_id = ?`,
      )
      .get(String(playlistId || ''), userId)
    if (!row) {
      throw new AppError('PLAYLIST_NOT_FOUND', '歌单不存在', 404)
    }
    return row
  }

  listUserPlaylists(userId) {
    this.requireVerifiedRegistered(userId)
    return this.db
      .prepare(
        `SELECT p.*,
                (
                  SELECT COUNT(*) FROM user_playlist_items i
                  WHERE i.playlist_id = p.id
                ) AS item_count,
                (
                  SELECT i.cover_url FROM user_playlist_items i
                  WHERE i.playlist_id = p.id AND i.cover_url != ''
                  ORDER BY i.added_at DESC LIMIT 1
                ) AS cover_url
         FROM user_playlists p
         WHERE p.user_id = ?
         ORDER BY p.updated_at DESC, p.created_at DESC`,
      )
      .all(userId)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        description: String(row.description || ''),
        coverUrl: String(row.cover_url || ''),
        itemCount: Number(row.item_count) || 0,
        createdAt: Number(row.created_at) || 0,
        updatedAt: Number(row.updated_at) || 0,
      }))
  }

  createUserPlaylist(userId, { name, description = '' }) {
    this.requireVerifiedRegistered(userId)
    const playlistName = String(name || '').trim()
    const playlistDescription = String(description || '').trim()
    if (!playlistName || [...playlistName].length > 60) {
      throw new AppError(
        'INVALID_PLAYLIST_NAME',
        '歌单名称长度需要为 1 至 60 个字符',
        400,
      )
    }
    if ([...playlistDescription].length > 300) {
      throw new AppError(
        'INVALID_PLAYLIST_DESCRIPTION',
        '歌单描述不能超过 300 个字符',
        400,
      )
    }
    const id = crypto.randomUUID()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO user_playlists
          (id, user_id, name, description, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, userId, playlistName, playlistDescription, now, now)
    return {
      id,
      name: playlistName,
      description: playlistDescription,
      coverUrl: '',
      itemCount: 0,
      createdAt: now,
      updatedAt: now,
    }
  }

  getUserPlaylist(userId, playlistId) {
    const playlist = this.requireUserPlaylist(userId, playlistId)
    const tracks = this.db
      .prepare(
        `SELECT * FROM user_playlist_items
         WHERE playlist_id = ?
         ORDER BY added_at ASC`,
      )
      .all(playlist.id)
      .map((row) => ({
        platform: String(row.platform),
        id: String(row.track_id),
        title: String(row.title),
        artists: JSON.parse(row.artists_json || '[]'),
        album: row.album_json ? JSON.parse(row.album_json) : null,
        coverUrl: String(row.cover_url || ''),
        durationMs: Number(row.duration_ms) || 0,
        addedAt: Number(row.added_at) || 0,
      }))
    return {
      playlist: {
        id: String(playlist.id),
        name: String(playlist.name),
        description: String(playlist.description || ''),
        coverUrl: tracks.find((track) => track.coverUrl)?.coverUrl || '',
        itemCount: tracks.length,
        createdAt: Number(playlist.created_at) || 0,
        updatedAt: Number(playlist.updated_at) || 0,
      },
      tracks,
    }
  }

  updateUserPlaylist(userId, playlistId, { name, description }) {
    const playlist = this.requireUserPlaylist(userId, playlistId)
    const nextName =
      name === undefined ? String(playlist.name) : String(name || '').trim()
    const nextDescription =
      description === undefined
        ? String(playlist.description || '')
        : String(description || '').trim()
    if (!nextName || [...nextName].length > 60) {
      throw new AppError(
        'INVALID_PLAYLIST_NAME',
        '歌单名称长度需要为 1 至 60 个字符',
        400,
      )
    }
    if ([...nextDescription].length > 300) {
      throw new AppError(
        'INVALID_PLAYLIST_DESCRIPTION',
        '歌单描述不能超过 300 个字符',
        400,
      )
    }
    this.db
      .prepare(
        `UPDATE user_playlists
         SET name = ?, description = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      )
      .run(nextName, nextDescription, Date.now(), playlist.id, userId)
    return this.getUserPlaylist(userId, playlist.id).playlist
  }

  deleteUserPlaylist(userId, playlistId) {
    const playlist = this.requireUserPlaylist(userId, playlistId)
    this.db
      .prepare(
        `DELETE FROM user_playlists
         WHERE id = ? AND user_id = ?`,
      )
      .run(playlist.id, userId)
    return { deleted: true }
  }

  addTrackToUserPlaylist(userId, playlistId, track) {
    const playlist = this.requireUserPlaylist(userId, playlistId)
    const normalized = normalizeUserHistoryTrack(track)
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO user_playlist_items
          (playlist_id, platform, track_id, title, artists_json, album_json,
           cover_url, duration_ms, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(playlist_id, platform, track_id) DO UPDATE SET
           title = excluded.title,
           artists_json = excluded.artists_json,
           album_json = excluded.album_json,
           cover_url = excluded.cover_url,
           duration_ms = excluded.duration_ms`,
      )
      .run(
        playlist.id,
        normalized.platform,
        normalized.id,
        normalized.title,
        JSON.stringify(normalized.artists),
        normalized.album ? JSON.stringify(normalized.album) : null,
        normalized.coverUrl,
        normalized.durationMs,
        now,
      )
    this.db
      .prepare(
        `UPDATE user_playlists SET updated_at = ? WHERE id = ?`,
      )
      .run(now, playlist.id)
    return this.getUserPlaylist(userId, playlist.id)
  }

  removeTrackFromUserPlaylist(userId, playlistId, platform, trackId) {
    const playlist = this.requireUserPlaylist(userId, playlistId)
    this.db
      .prepare(
        `DELETE FROM user_playlist_items
         WHERE playlist_id = ? AND platform = ? AND track_id = ?`,
      )
      .run(
        playlist.id,
        String(platform || '').trim(),
        String(trackId || '').trim(),
      )
    this.db
      .prepare(
        `UPDATE user_playlists SET updated_at = ? WHERE id = ?`,
      )
      .run(Date.now(), playlist.id)
    return { removed: true }
  }

  async cancelQQQr(loginId, userId) {
    const row = this.findQr(loginId, userId)
    const provider = this.service.getProvider('qq')
    if (typeof provider.cancelQr === 'function') {
      await provider.cancelQr({ key: row.provider_key }).catch(() => {})
    }
    this.db
      .prepare(
        `UPDATE qr_login_sessions SET status = 'cancelled'
         WHERE login_id_hash = ?`,
      )
      .run(row.login_id_hash)
    return { cancelled: true }
  }

  unbindQQ(userId) {
    return this.unbindPlatform(userId, 'qq')
  }

  unbindPlatform(userId, platform) {
    this.requireUser(userId)
    this.db
      .prepare(
        `DELETE FROM platform_accounts
         WHERE user_id = ? AND platform = ?`,
      )
      .run(userId, platform)
    return { unbound: true }
  }

  cleanupExpiredPlatformCredentials(now = Date.now()) {
    this.db
      .prepare(
        `UPDATE platform_accounts
         SET status = 'expired'
         WHERE status = 'active'
           AND id IN (
             SELECT platform_account_id
             FROM platform_credentials
             WHERE expires_at IS NOT NULL AND expires_at <= ?
           )`,
      )
      .run(now)
    const result = this.db
      .prepare(
        `DELETE FROM platform_credentials
         WHERE expires_at IS NOT NULL AND expires_at <= ?`,
      )
      .run(now)
    return { deletedCredentials: Number(result.changes) || 0 }
  }

  cleanupExpiredAuthRecords(now = Date.now()) {
    const emailTokens = this.db
      .prepare(
        `DELETE FROM email_tokens
         WHERE used_at IS NOT NULL OR expires_at <= ?`,
      )
      .run(now)
    const sessions = this.db
      .prepare(
        `DELETE FROM minimo_sessions
         WHERE revoked_at IS NOT NULL OR expires_at <= ?`,
      )
      .run(now)
    return {
      deletedEmailTokens: Number(emailTokens.changes) || 0,
      deletedSessions: Number(sessions.changes) || 0,
    }
  }

  cleanupInactiveAnonymousUsers(now = Date.now()) {
    const cutoff = now - ANONYMOUS_USER_RETENTION_MS
    const result = this.db
      .prepare(
        `DELETE FROM minimo_users
         WHERE type = 'anonymous'
           AND COALESCE(last_seen_at, created_at) < ?
           AND NOT EXISTS (
             SELECT 1 FROM minimo_sessions s
             WHERE s.user_id = minimo_users.id
               AND s.revoked_at IS NULL
               AND s.expires_at > ?
           )`,
      )
      .run(cutoff, now)
    return { deletedUsers: Number(result.changes) || 0 }
  }
}

module.exports = {
  AccountService,
  hashToken,
}
