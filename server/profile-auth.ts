import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import type { DatabaseSync } from 'node:sqlite'

export type ProfileRecord = { id: string; name: string; database_file: string; initial_balance: number; created_at: string }
export type ProfileMember = { id: string; name: string; role: 'owner' | 'staff' }
export type AuthenticatedMember = { userId: number; username: string; isAdmin: boolean }
export type LoginAttemptStore = Map<string, { failures: number; blockedUntil: number }>

const SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000
const LOGIN_LOCK_DURATION_MS = 60 * 1000
const dummyPasswordHash = hashPassword(randomBytes(32).toString('hex'))

function loginAttemptKey(client: string, username: string): string {
  return `${client}\0${username.toLowerCase()}`
}

function clearLoginAttempts(attempts: LoginAttemptStore, username: string): void {
  const suffix = `\0${username.toLowerCase()}`
  for (const key of attempts.keys()) {
    if (key.endsWith(suffix)) attempts.delete(key)
  }
}

export function migrateProfileAuthSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL CHECK(length(trim(name)) > 0),
      database_file TEXT NOT NULL UNIQUE,
      initial_balance INTEGER NOT NULL CHECK(typeof(initial_balance) = 'integer' AND initial_balance >= 0),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS profile_members (
      user_id INTEGER NOT NULL,
      profile_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('owner', 'staff')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY(user_id, profile_id),
      FOREIGN KEY(user_id) REFERENCES users(id),
      FOREIGN KEY(profile_id) REFERENCES profiles(id)
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
  `)
  const userColumns = new Set((db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((column) => column.name))
  if (!userColumns.has('is_admin')) db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0, 1))')
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 64)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':')
  if (!saltHex || !hashHex || !/^[0-9a-f]{32}$/.test(saltHex) || !/^[0-9a-f]{128}$/.test(hashHex)) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length)
  return timingSafeEqual(actual, expected)
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function validCredentials(username: unknown, password: unknown): boolean {
  return typeof username === 'string' && /^[a-zA-Z0-9._-]{3,40}$/.test(username)
    && typeof password === 'string' && password.length >= 12 && password.length <= 256
}

function profilesFor(db: DatabaseSync, userId: number): ProfileMember[] {
  const user = db.prepare('SELECT is_admin FROM users WHERE id = ? AND active = 1').get(userId) as { is_admin: number } | undefined
  if (user?.is_admin) {
    return db.prepare(`SELECT id, name, 'owner' AS role FROM profiles ORDER BY name COLLATE NOCASE`).all() as ProfileMember[]
  }
  return db.prepare(`SELECT p.id, p.name, m.role FROM profile_members m
    JOIN profiles p ON p.id = m.profile_id JOIN users u ON u.id = m.user_id
    WHERE m.user_id = ? AND u.active = 1 ORDER BY p.name COLLATE NOCASE`).all(userId) as ProfileMember[]
}

export function canAccessProfile(db: DatabaseSync, userId: number, profileId: string): boolean {
  const user = db.prepare('SELECT is_admin FROM users WHERE id = ? AND active = 1').get(userId) as { is_admin: number } | undefined
  if (user?.is_admin) return true
  return Boolean(db.prepare('SELECT 1 FROM profile_members WHERE user_id = ? AND profile_id = ?').get(userId, profileId))
}

export function canManageProfile(db: DatabaseSync, userId: number, profileId: string): boolean {
  const user = db.prepare('SELECT is_admin FROM users WHERE id = ? AND active = 1').get(userId) as { is_admin: number } | undefined
  if (user?.is_admin) return true
  return Boolean(db.prepare("SELECT 1 FROM profile_members WHERE user_id = ? AND profile_id = ? AND role = 'owner'").get(userId, profileId))
}

function createSession(db: DatabaseSync, userId: number): string {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString())
  const token = randomBytes(32).toString('base64url')
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .run(hashToken(token), userId, new Date(Date.now() + SESSION_LIFETIME_MS).toISOString())
  return token
}

export function createAuthRouter(db: DatabaseSync, createProfile: (name: string, initialBalance: number) => ProfileRecord, attempts: LoginAttemptStore = new Map()): Router {
  const router = Router()
  const setupSecret = process.env.TARISH_SETUP_SECRET

  router.get('/status', (_req, res) => {
    const result = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }
    const profiles = db.prepare('SELECT COUNT(*) AS count FROM profiles').get() as { count: number }
    return res.json({
      setupRequired: result.count === 0,
      setupSecretConfigured: Boolean(setupSecret && setupSecret.length >= 32),
      existingProfileCount: profiles.count,
    })
  })

  router.post('/setup', (req, res) => {
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
      return res.status(409).json({ error: 'تم إعداد حساب المالك مسبقًا' })
    }
    if (!setupSecret || setupSecret.length < 32) return res.status(503).json({ error: 'إعداد الحساب الأول يتطلب رمز TARISH_SETUP_SECRET عشوائيًا لا يقل عن 32 حرفًا' })
    const suppliedSecret = typeof req.body.setupSecret === 'string' ? Buffer.from(req.body.setupSecret) : Buffer.alloc(0)
    const expectedSecret = Buffer.from(setupSecret)
    if (suppliedSecret.length !== expectedSecret.length || !timingSafeEqual(suppliedSecret, expectedSecret)) {
      return res.status(403).json({ error: 'رمز الإعداد الأول غير صحيح' })
    }
    const { username, password, profileName, initialBalance } = req.body as Record<string, unknown>
    if (typeof username !== 'string' || typeof password !== 'string' || !validCredentials(username, password)) {
      return res.status(400).json({ error: 'اسم المستخدم من 3 إلى 40 حرفًا، وكلمة المرور 12 حرفًا على الأقل' })
    }
    const existingProfile = db.prepare('SELECT id FROM profiles ORDER BY created_at, id LIMIT 1').get() as { id: string } | undefined
    if (!existingProfile && (typeof profileName !== 'string' || !profileName.trim() || profileName.trim().length > 80)) {
      return res.status(400).json({ error: 'أدخل اسمًا صحيحًا للملف المالي' })
    }
    if (!existingProfile && (!Number.isSafeInteger(initialBalance) || (initialBalance as number) < 0)) {
      return res.status(400).json({ error: 'الرصيد الافتتاحي يجب أن يكون عددًا صحيحًا موجبًا أو صفرًا' })
    }
    try {
      const profile = existingProfile
        ? db.prepare('SELECT id, name, database_file, initial_balance, created_at FROM profiles WHERE id = ?').get(existingProfile.id) as ProfileRecord
        : createProfile((profileName as string).trim(), initialBalance as number)
      db.exec('BEGIN IMMEDIATE')
      try {
        const user = db.prepare('INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, 1)').run(username, hashPassword(password))
        db.prepare("INSERT INTO profile_members (user_id, profile_id, role) VALUES (?, ?, 'owner')").run(user.lastInsertRowid, profile.id)
        const token = createSession(db, Number(user.lastInsertRowid))
        db.exec('COMMIT')
        return res.status(201).json({
          token,
          user: { id: Number(user.lastInsertRowid), username, role: 'owner', isAdmin: true },
          profiles: profilesFor(db, Number(user.lastInsertRowid)),
        })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إعداد الحساب والملف المالي' })
    }
  })

  router.post('/login', (req, res) => {
    const client = req.ip || 'unknown'
    const username = typeof req.body.username === 'string' ? req.body.username : ''
    const key = loginAttemptKey(client, username)
    let attempt = attempts.get(key)
    if (attempt && attempt.blockedUntil > Date.now()) return res.status(429).json({ error: 'محاولات كثيرة؛ حاول بعد دقيقة' })
    if (attempt?.blockedUntil) {
      attempts.delete(key)
      attempt = undefined
    }
    const password = typeof req.body.password === 'string' ? req.body.password : ''
    const user = db.prepare('SELECT id, username, password_hash, is_admin FROM users WHERE username = ? AND active = 1').get(username) as { id: number; username: string; password_hash: string; is_admin: number } | undefined
    const passwordMatches = verifyPassword(password, user?.password_hash ?? dummyPasswordHash)
    if (!user || !passwordMatches) {
      const failures = (attempt?.failures ?? 0) + 1
      attempts.set(key, { failures, blockedUntil: failures >= 5 ? Date.now() + LOGIN_LOCK_DURATION_MS : 0 })
      return res.status(failures >= 5 ? 429 : 401).json({ error: failures >= 5 ? 'محاولات كثيرة؛ حاول بعد دقيقة' : 'اسم المستخدم أو كلمة المرور غير صحيحة' })
    }
    attempts.delete(key)
    const token = createSession(db, user.id)
    return res.json({
      token,
      user: { id: user.id, username: user.username, isAdmin: Boolean(user.is_admin) },
      profiles: profilesFor(db, user.id),
    })
  })

  router.get('/me', (req, res) => {
    const auth = authenticateSession(db, req.header('authorization'))
    if (!auth) return res.status(401).json({ error: 'انتهت الجلسة؛ سجّل الدخول مجددًا' })
    return res.json({
      user: { id: auth.userId, username: auth.username, isAdmin: auth.isAdmin },
      profiles: profilesFor(db, auth.userId),
    })
  })

  router.post('/logout', (req, res) => {
    const token = bearerToken(req.header('authorization'))
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
    return res.json({ success: true })
  })

  router.post('/password', (req, res) => {
    const auth = authenticateSession(db, req.header('authorization'))
    if (!auth) return res.status(401).json({ error: 'انتهت الجلسة؛ سجّل الدخول مجددًا' })
    const currentPassword = typeof req.body.currentPassword === 'string' ? req.body.currentPassword : ''
    const password = req.body.password
    const user = db.prepare('SELECT password_hash FROM users WHERE id = ? AND active = 1').get(auth.userId) as { password_hash: string } | undefined
    if (!user || !verifyPassword(currentPassword, user.password_hash)) return res.status(401).json({ error: 'كلمة المرور الحالية غير صحيحة' })
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) return res.status(400).json({ error: 'كلمة المرور الجديدة يجب أن تكون 12 حرفًا على الأقل' })
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), auth.userId)
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(auth.userId)
      db.exec('COMMIT')
      clearLoginAttempts(attempts, auth.username)
      return res.json({ success: true })
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  })

  return router
}

export function authenticateSession(db: DatabaseSync, authorization: string | undefined): AuthenticatedMember | null {
  const token = bearerToken(authorization)
  if (!token) return null
  const row = db.prepare(`SELECT s.user_id AS userId, u.username, u.is_admin AS isAdmin FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`).get(hashToken(token), new Date().toISOString()) as { userId: number; username: string; isAdmin: number } | undefined
  if (row) return { ...row, isAdmin: Boolean(row.isAdmin) }
  return null
}

function bearerToken(authorization: string | undefined): string | null {
  const match = authorization?.match(/^Bearer ([A-Za-z0-9_-]{40,60})$/)
  return match?.[1] ?? null
}

export function createProfileRouter(
  identityDb: DatabaseSync,
  isHosted: boolean,
  createProfile: (name: string, initialBalance: number) => ProfileRecord,
): Router {
  const router = Router()

  router.get('/', (req, res) => {
    if (!isHosted) {
      return res.json(identityDb.prepare('SELECT id, name, initial_balance AS initialBalance FROM profiles ORDER BY created_at').all())
    }
    const auth = authenticateSession(identityDb, req.header('authorization'))
    if (!auth) return res.status(401).json({ error: 'سجّل الدخول لعرض الملفات المالية' })
    return res.json(profilesFor(identityDb, auth.userId))
  })

  router.post('/', (req, res) => {
    let ownerId: number | null = null
    if (isHosted) {
      const auth = authenticateSession(identityDb, req.header('authorization'))
      if (!auth) return res.status(401).json({ error: 'سجّل الدخول لإنشاء ملف مالي' })
      const currentProfileId = req.header('x-tarish-profile')
      if (!auth.isAdmin && (!currentProfileId || !canManageProfile(identityDb, auth.userId, currentProfileId))) {
        return res.status(403).json({ error: 'إدارة الملفات المالية متاحة للمالك فقط' })
      }
      ownerId = auth.userId
    }
    const { name, initialBalance } = req.body as Record<string, unknown>
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 80) return res.status(400).json({ error: 'أدخل اسمًا صحيحًا للملف المالي' })
    if (!Number.isSafeInteger(initialBalance) || (initialBalance as number) < 0) return res.status(400).json({ error: 'الرصيد الافتتاحي يجب أن يكون عددًا صحيحًا موجبًا أو صفرًا' })
    try {
      const profile = createProfile(name.trim(), initialBalance as number)
      if (ownerId !== null) identityDb.prepare("INSERT INTO profile_members (user_id, profile_id, role) VALUES (?, ?, 'owner')").run(ownerId, profile.id)
      return res.status(201).json({ id: profile.id, name: profile.name, initialBalance: profile.initial_balance })
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر إنشاء الملف المالي' })
    }
  })

  return router
}

export function createUsersRouter(identityDb: DatabaseSync, attempts: LoginAttemptStore = new Map()): Router {
  const router = Router()

  router.get('/', (req, res) => {
    const auth = authenticateSession(identityDb, req.header('authorization'))
    const profileId = req.header('x-tarish-profile')
    if (!auth || !profileId) return res.status(401).json({ error: 'سجّل الدخول واختر ملفًا ماليًا' })
    if (!canManageProfile(identityDb, auth.userId, profileId)) return res.status(403).json({ error: 'إدارة المستخدمين متاحة للمالك فقط' })
    const users = identityDb.prepare(`SELECT u.id, u.username, u.active, m.role FROM profile_members m
      JOIN users u ON u.id = m.user_id WHERE m.profile_id = ? ORDER BY m.role, u.username COLLATE NOCASE`).all(profileId)
    return res.json(users)
  })

  router.post('/', (req, res) => {
    const auth = authenticateSession(identityDb, req.header('authorization'))
    const profileId = req.header('x-tarish-profile')
    if (!auth || !profileId) return res.status(401).json({ error: 'سجّل الدخول واختر ملفًا ماليًا' })
    if (!canManageProfile(identityDb, auth.userId, profileId)) return res.status(403).json({ error: 'إدارة المستخدمين متاحة للمالك فقط' })
    const { username, password } = req.body as Record<string, unknown>
    if (typeof username !== 'string' || typeof password !== 'string' || !validCredentials(username, password)) {
      return res.status(400).json({ error: 'اسم المستخدم من 3 إلى 40 حرفًا، وكلمة المرور 12 حرفًا على الأقل' })
    }
    identityDb.exec('BEGIN IMMEDIATE')
    try {
      const user = identityDb.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run(username, hashPassword(password))
      identityDb.prepare("INSERT INTO profile_members (user_id, profile_id, role) VALUES (?, ?, 'staff')").run(user.lastInsertRowid, profileId)
      identityDb.exec('COMMIT')
      return res.status(201).json({ id: Number(user.lastInsertRowid), username, active: 1, role: 'staff' })
    } catch (error) {
      identityDb.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error && error.message.includes('UNIQUE') ? 'اسم المستخدم مستخدم مسبقًا' : error instanceof Error ? error.message : 'تعذر إنشاء المستخدم' })
    }
  })

  router.put('/:id/password', (req, res) => {
    const auth = authenticateSession(identityDb, req.header('authorization'))
    const profileId = req.header('x-tarish-profile')
    if (!auth || !profileId) return res.status(401).json({ error: 'سجّل الدخول واختر ملفًا ماليًا' })
    if (!canManageProfile(identityDb, auth.userId, profileId)) return res.status(403).json({ error: 'إدارة المستخدمين متاحة للمالك فقط' })
    const userId = Number(req.params.id)
    const password = req.body.password
    if (!Number.isSafeInteger(userId) || userId <= 0 || userId === auth.userId) return res.status(400).json({ error: 'اختر مستخدمًا آخر صالحًا' })
    if (typeof password !== 'string' || password.length < 12 || password.length > 256) return res.status(400).json({ error: 'كلمة المرور يجب أن تكون 12 حرفًا على الأقل' })
    const member = identityDb.prepare(`SELECT m.role, u.username FROM profile_members m
      JOIN users u ON u.id = m.user_id WHERE m.user_id = ? AND m.profile_id = ?`).get(userId, profileId) as { role: string; username: string } | undefined
    if (!member) return res.status(404).json({ error: 'المستخدم غير موجود في هذا الملف المالي' })
    if (member.role === 'owner') return res.status(403).json({ error: 'لا يمكن تغيير كلمة مرور مالك آخر' })
    identityDb.exec('BEGIN IMMEDIATE')
    try {
      identityDb.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), userId)
      identityDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
      identityDb.exec('COMMIT')
      clearLoginAttempts(attempts, member.username)
      return res.json({ success: true })
    } catch (error) {
      identityDb.exec('ROLLBACK')
      return res.status(400).json({ error: error instanceof Error ? error.message : 'تعذر تغيير كلمة المرور' })
    }
  })

  router.put('/:id/active', (req, res) => {
    const auth = authenticateSession(identityDb, req.header('authorization'))
    const profileId = req.header('x-tarish-profile')
    if (!auth || !profileId) return res.status(401).json({ error: 'سجّل الدخول واختر ملفًا ماليًا' })
    if (!canManageProfile(identityDb, auth.userId, profileId)) return res.status(403).json({ error: 'إدارة المستخدمين متاحة للمالك فقط' })
    const userId = Number(req.params.id)
    if (!Number.isSafeInteger(userId) || userId <= 0 || userId === auth.userId || typeof req.body.active !== 'boolean') {
      return res.status(400).json({ error: 'تعذر تغيير حالة المستخدم' })
    }
    const member = identityDb.prepare('SELECT role FROM profile_members WHERE user_id = ? AND profile_id = ?').get(userId, profileId) as { role: string } | undefined
    if (!member) return res.status(404).json({ error: 'المستخدم غير موجود في هذا الملف المالي' })
    if (member.role === 'owner') return res.status(403).json({ error: 'لا يمكن إيقاف حساب مالك آخر' })
    identityDb.prepare('UPDATE users SET active = ? WHERE id = ?').run(Number(req.body.active), userId)
    if (!req.body.active) identityDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId)
    return res.json({ success: true })
  })

  return router
}
