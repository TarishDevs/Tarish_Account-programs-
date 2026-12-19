import express from 'express'
import { DatabaseSync } from 'node:sqlite'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { canAccessProfile, createAuthRouter, createProfileRouter, createUsersRouter, migrateProfileAuthSchema, type LoginAttemptStore, type ProfileRecord } from './profile-auth.js'

let db: DatabaseSync
let server: ReturnType<ReturnType<typeof express>['listen']>
let baseUrl: string
let nextProfile = 0
let previousSetupSecret: string | undefined
let loginAttempts: LoginAttemptStore

beforeEach(async () => {
  previousSetupSecret = process.env.TARISH_SETUP_SECRET
  process.env.TARISH_SETUP_SECRET = 'test-only-bootstrap-secret-at-least-32'
  nextProfile = 0
  loginAttempts = new Map()
  db = new DatabaseSync(':memory:')
  migrateProfileAuthSchema(db)
  const app = express()
  app.use(express.json())
  const createProfile = (name: string, initialBalance: number): ProfileRecord => {
    nextProfile += 1
    const id = `profile-${nextProfile}`
    const databaseFile = `${id}.sqlite`
    db.prepare('INSERT INTO profiles (id, name, database_file, initial_balance) VALUES (?, ?, ?, ?)')
      .run(id, name, databaseFile, initialBalance)
    return { id, name, database_file: databaseFile, initial_balance: initialBalance, created_at: new Date().toISOString() }
  }
  app.use('/api/auth', createAuthRouter(db, createProfile, loginAttempts))
  app.use('/api/profiles', createProfileRouter(db, true, createProfile))
  app.use('/api/users', createUsersRouter(db, loginAttempts))
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve) })
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
})

afterEach(async () => {
  if (server) await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  db.close()
  if (previousSetupSecret === undefined) delete process.env.TARISH_SETUP_SECRET
  else process.env.TARISH_SETUP_SECRET = previousSetupSecret
})

async function request<T>(path: string, options: { method?: string; body?: unknown; token?: string; profileId?: string } = {}) {
  const headers = new Headers()
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  if (options.token) headers.set('Authorization', `Bearer ${options.token}`)
  if (options.profileId) headers.set('X-Tarish-Profile', options.profileId)
  const response = await fetch(`${baseUrl}${path}`, {
    method: options.method || 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  return { response, data: await response.json() as T & { error?: string } }
}

async function createOwner() {
  return request<{ token: string; user: { id: number }; profiles: ProfileRecord[] }>('/auth/setup', {
    method: 'POST',
    body: { setupSecret: 'test-only-bootstrap-secret-at-least-32', username: 'owner', password: 'a-very-secure-test-password', profileName: 'Main company', initialBalance: 125000 },
  })
}

describe('hosted profile authentication', () => {
  it('requires the server bootstrap secret and records the initial profile balance', async () => {
    const blocked = await request('/auth/setup', {
      method: 'POST',
      body: { setupSecret: 'wrong', username: 'owner', password: 'a-very-secure-test-password', profileName: 'Main company', initialBalance: 125000 },
    })
    expect(blocked.response.status).toBe(403)
    expect(db.prepare('SELECT COUNT(*) AS count FROM profiles').get()).toEqual({ count: 0 })

    const setup = await createOwner()
    expect(setup.response.status).toBe(201)
    expect(setup.data.profiles[0]).toMatchObject({ name: 'Main company', role: 'owner' })
    expect(db.prepare('SELECT initial_balance FROM profiles WHERE id = ?').get('profile-1')).toEqual({ initial_balance: 125000 })
    expect(db.prepare('SELECT password_hash, is_admin FROM users WHERE id = ?').get(setup.data.user.id)).toMatchObject({ is_admin: 1 })
    expect(db.prepare('SELECT password_hash FROM users WHERE id = ?').get(setup.data.user.id)).not.toMatchObject({ password_hash: 'a-very-secure-test-password' })

    const invalidLogin = await request('/auth/login', { method: 'POST', body: { username: 'owner', password: 'wrong-password' } })
    expect(invalidLogin.response.status).toBe(401)
    const login = await request<{ token: string; profiles: { id: string; role: string }[] }>('/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'a-very-secure-test-password' },
    })
    expect(login.response.status).toBe(200)
    expect(login.data.profiles).toEqual([{ id: 'profile-1', name: 'Main company', role: 'owner' }])
  })

  it('gives the bootstrap administrator access to imported profiles without creating duplicates', async () => {
    db.prepare('INSERT INTO profiles (id, name, database_file, initial_balance) VALUES (?, ?, ?, ?)')
      .run('imported-profile-a', 'Imported alpha', 'imported-profile-a.sqlite', 0)
    db.prepare('INSERT INTO profiles (id, name, database_file, initial_balance) VALUES (?, ?, ?, ?)')
      .run('imported-profile-b', 'Imported beta', 'imported-profile-b.sqlite', 0)
    const setup = await request<{ token: string; user: { id: number }; profiles: { id: string; role: string }[] }>('/auth/setup', {
      method: 'POST',
      body: { setupSecret: 'test-only-bootstrap-secret-at-least-32', username: 'admin-user', password: 'a-very-secure-test-password' },
    })
    expect(setup.response.status).toBe(201)
    expect(setup.data.profiles).toEqual([
      { id: 'imported-profile-a', name: 'Imported alpha', role: 'owner' },
      { id: 'imported-profile-b', name: 'Imported beta', role: 'owner' },
    ])
    expect(db.prepare('SELECT COUNT(*) AS count FROM profiles').get()).toEqual({ count: 2 })
    expect(canAccessProfile(db, setup.data.user.id, 'imported-profile-a')).toBe(true)
    expect(canAccessProfile(db, setup.data.user.id, 'imported-profile-b')).toBe(true)
    const staff = await request<{ id: number }>('/users', {
      method: 'POST',
      token: setup.data.token,
      profileId: 'imported-profile-b',
      body: { username: 'second-account', password: 'another-secure-password' },
    })
    expect(staff.response.status).toBe(201)
    expect(canAccessProfile(db, staff.data.id, 'imported-profile-a')).toBe(false)
    expect(canAccessProfile(db, staff.data.id, 'imported-profile-b')).toBe(true)
  })

  it('isolates profile membership and restricts profile and account administration to owners', async () => {
    const owner = await createOwner()
    const firstProfile = owner.data.profiles[0].id
    const secondProfile = await request<{ id: string; name: string }>('/profiles', {
      method: 'POST',
      token: owner.data.token,
      profileId: firstProfile,
      body: { name: 'Second company', initialBalance: 0 },
    })
    expect(secondProfile.response.status).toBe(201)
    expect(canAccessProfile(db, owner.data.user.id, secondProfile.data.id)).toBe(true)

    const staff = await request<{ id: number }>('/users', {
      method: 'POST',
      token: owner.data.token,
      profileId: firstProfile,
      body: { username: 'accountant', password: 'another-secure-password' },
    })
    expect(canAccessProfile(db, staff.data.id, secondProfile.data.id)).toBe(false)
    expect(staff.response.status).toBe(201)

    const staffLogin = await request<{ token: string; profiles: { id: string; role: string }[] }>('/auth/login', {
      method: 'POST',
      body: { username: 'accountant', password: 'another-secure-password' },
    })
    expect(staffLogin.data.profiles).toEqual([{ id: firstProfile, name: 'Main company', role: 'staff' }])
    const deniedUsers = await request('/users', { token: staffLogin.data.token, profileId: firstProfile })
    expect(deniedUsers.response.status).toBe(403)
    const deniedProfileCreation = await request('/profiles', {
      method: 'POST',
      token: staffLogin.data.token,
      profileId: firstProfile,
      body: { name: 'Unauthorized', initialBalance: 0 },
    })
    expect(deniedProfileCreation.response.status).toBe(403)
    const secondProfileAccess = await request('/users', { token: staffLogin.data.token, profileId: secondProfile.data.id })
    expect(secondProfileAccess.response.status).toBe(403)
  })

  it('supports owner password resets and disables affected sessions', async () => {
    const owner = await createOwner()
    const profileId = owner.data.profiles[0].id
    const staff = await request<{ id: number }>('/users', {
      method: 'POST',
      token: owner.data.token,
      profileId,
      body: { username: 'staff-user', password: 'staff-password-1234' },
    })
    const login = await request<{ token: string }>('/auth/login', {
      method: 'POST',
      body: { username: 'staff-user', password: 'staff-password-1234' },
    })
    for (let failure = 0; failure < 5; failure += 1) {
      const failedLogin = await request('/auth/login', {
        method: 'POST',
        body: { username: 'staff-user', password: 'incorrect-password' },
      })
      expect(failedLogin.response.status).toBe(failure === 4 ? 429 : 401)
    }
    const ownerLogin = await request('/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'a-very-secure-test-password' },
    })
    expect(ownerLogin.response.status).toBe(200)
    const reset = await request(`/users/${staff.data.id}/password`, {
      method: 'PUT',
      token: owner.data.token,
      profileId,
      body: { password: 'new-staff-password-1234' },
    })
    expect(reset.response.status).toBe(200)
    const oldSession = await request('/auth/me', { token: login.data.token })
    expect(oldSession.response.status).toBe(401)
    const newLogin = await request('/auth/login', {
      method: 'POST',
      body: { username: 'staff-user', password: 'new-staff-password-1234' },
    })
    expect(newLogin.response.status).toBe(200)
  })

  it('clears the login lock after changing the current users password', async () => {
    const owner = await createOwner()
    for (let failure = 0; failure < 5; failure += 1) {
      const failedLogin = await request('/auth/login', {
        method: 'POST',
        body: { username: 'owner', password: 'incorrect-password' },
      })
      expect(failedLogin.response.status).toBe(failure === 4 ? 429 : 401)
    }

    const change = await request('/auth/password', {
      method: 'POST',
      token: owner.data.token,
      body: { currentPassword: 'a-very-secure-test-password', password: 'a-different-secure-password' },
    })
    expect(change.response.status).toBe(200)
    const login = await request('/auth/login', {
      method: 'POST',
      body: { username: 'owner', password: 'a-different-secure-password' },
    })
    expect(login.response.status).toBe(200)
  })

  it('releases a login lock after one minute', async () => {
    await createOwner()
    const originalNow = Date.now
    let now = originalNow()
    Date.now = () => now
    try {
      for (let failure = 0; failure < 5; failure += 1) {
        const failedLogin = await request('/auth/login', {
          method: 'POST',
          body: { username: 'owner', password: 'incorrect-password' },
        })
        expect(failedLogin.response.status).toBe(failure === 4 ? 429 : 401)
      }

      now += 59_999
      const stillBlocked = await request('/auth/login', {
        method: 'POST',
        body: { username: 'owner', password: 'a-very-secure-test-password' },
      })
      expect(stillBlocked.response.status).toBe(429)
      expect(stillBlocked.data.error).toBe('محاولات كثيرة؛ حاول بعد دقيقة')

      now += 1
      const unlocked = await request('/auth/login', {
        method: 'POST',
        body: { username: 'owner', password: 'a-very-secure-test-password' },
      })
      expect(unlocked.response.status).toBe(200)
    } finally {
      Date.now = originalNow
    }
  })
})
