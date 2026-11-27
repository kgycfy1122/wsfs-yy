import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import express from 'express'
import session from 'express-session'
import argon2 from 'argon2'
import { createPool } from 'mysql2/promise'
import { database } from '../dist/db.js'
import { redisClient } from '../dist/redis.js'
import { config } from '../dist/config.js'
import { hashOptions } from '../dist/security/passwords.js'
import usersRouter from '../dist/routes/users.js'
import authRouter from '../dist/routes/auth.js'
import { requireActiveUser } from '../dist/middleware/require-active-user.js'
import { requireAdmin } from '../dist/middleware/admin.js'

test('user profiles, role boundaries and password/session changes against isolated MySQL', {
  skip: process.env.RUN_MYSQL_USER_TESTS !== '1',
}, async (t) => {
  const schema = 'operations_users_test_' + randomUUID().replaceAll('-', '')
  assert.match(schema, /^operations_users_test_[a-f0-9]{32}$/)
  const original = { query: database.query, execute: database.execute, getConnection: database.getConnection,
    get: redisClient.get, del: redisClient.del, eval: redisClient.eval }
  const initialPassword = 'Initial-test#12345'
  let pool, server, created = false
  try {
    await original.query.call(database, 'CREATE DATABASE `' + schema + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci')
    created = true
    pool = createPool({ host: config.database.host, port: config.database.port, user: config.database.user,
      password: config.database.password, database: schema, connectionLimit: 5, charset: 'utf8mb4' })
    for (const file of ['001_create_users.sql', '043_add_user_profiles.sql']) {
      await pool.query(await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8'))
    }
    const hash = await argon2.hash(initialPassword, hashOptions)
    await pool.query('INSERT INTO users (id,username,password_hash,role) VALUES ?', [[
      [1, 'super', hash, 'super_admin'], [2, 'admin', hash, 'admin'], [3, 'operator', hash, 'operator'],
      [4, 'other_admin', hash, 'admin'], [5, 'other_super', hash, 'super_admin'],
    ]])
    database.query = pool.query.bind(pool); database.execute = pool.execute.bind(pool); database.getConnection = pool.getConnection.bind(pool)
    redisClient.get = async () => null; redisClient.del = async () => 0; redisClient.eval = async () => 1
    const app = express()
    app.use(express.json())
    app.use(session({ secret: randomUUID(), resave: false, saveUninitialized: false }))
    app.use('/auth', authRouter)
    app.use('/users', usersRouter)
    app.get('/private', requireActiveUser, (_request, response) => response.json({ ok: true }))
    app.get('/admin-only', requireAdmin, (_request, response) => response.json({ ok: true }))
    app.use((_error, _request, response, _next) => response.status(500).json({ error: { message: 'test failure' } }))
    server = await new Promise((resolve) => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)) })
    const base = `http://127.0.0.1:${server.address().port}`
    const request = (path, cookie, method = 'GET', body, origin = config.allowedOrigins[0]) => fetch(base + path, {
      method, headers: { ...(cookie ? { Cookie: cookie } : {}), Origin: origin, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    async function login(username, password = initialPassword) {
      const response = await request('/auth/login', null, 'POST', { username, password })
      assert.equal(response.status, 200)
      return response.headers.get('set-cookie').split(';')[0]
    }
    const superCookie = await login('super'), adminCookie = await login('admin'), operatorCookie = await login('operator')
    const record = async (id) => (await pool.query('SELECT * FROM users WHERE id = ?', [id]))[0][0]

    await t.test('only active administrators can list or modify users; writes require allowed origin', async () => {
      assert.equal((await request('/users')).status, 401)
      assert.equal((await request('/users', operatorCookie)).status, 403)
      assert.equal((await request('/users/3', operatorCookie, 'PATCH', { position: '越权' })).status, 403)
      assert.equal((await request('/users/3', adminCookie, 'PATCH', { position: '越权' }, 'https://invalid.example')).status, 403)
      const response = await request('/users', adminCookie)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      const body = await response.json()
      assert.equal(body.users.length, 5)
      assert.equal(body.passwordMinLength, config.passwordMinLength)
      assert.ok(body.users.every((user) => !('password_hash' in user) && !('passwordHash' in user) && !('session_version' in user)))
      assert.equal((await record(3)).position, null)
    })

    await t.test('profile fields persist exactly and login/me exposes current read-only personal information', async () => {
      const fields = { displayName: "张三' OR 1=1", position: '淘宝运营', department: '运营部', phone: '+86 13800138000', email: 'member@example.com' }
      const response = await request('/users/3', adminCookie, 'PATCH', fields)
      assert.equal(response.status, 200)
      const body = await response.json()
      for (const [key, value] of Object.entries(fields)) assert.equal(body.user[key], value)
      const me = await (await request('/auth/me', operatorCookie)).json()
      assert.equal(me.user.position, '淘宝运营')
      assert.equal(me.user.displayName, fields.displayName)
      assert.equal((await record(3)).session_version, 0, 'ordinary profile edits do not revoke sessions')
      assert.equal((await request('/users/3', adminCookie, 'PATCH', { phone: '', email: null })).status, 200)
      assert.equal((await record(3)).phone, null)
    })

    await t.test('invalid and protected fields cannot overwrite a profile or change credentials', async () => {
      const before = await record(3)
      for (const payload of [{ username: 'rename' }, { password_hash: 'injection' }, { session_version: 0 },
        { email: 'invalid' }, { displayName: 'x'.repeat(81) }, { phone: 'abc' }, { isActive: 'true' },
        { password: 'x' }, { password: '' }, { role: 'invalid' }, {}, []]) {
        assert.equal((await request('/users/3', adminCookie, 'PATCH', payload)).status, 400, JSON.stringify(payload))
      }
      assert.equal((await request('/users/not-an-id', superCookie, 'PATCH', { position: 'a' })).status, 400)
      assert.equal((await request('/users/999', superCookie, 'PATCH', { position: 'a' })).status, 404)
      assert.deepEqual(await record(3), before)
    })

    await t.test('admins cannot grant roles or reset/disable another administrator', async () => {
      for (const [id, payload] of [[3, { role: 'admin' }], [4, { password: 'Forbidden-test#123' }],
        [5, { password: 'Forbidden-test#123' }], [4, { isActive: false }]]) {
        assert.equal((await request('/users/' + id, adminCookie, 'PATCH', payload)).status, 403)
      }
      assert.equal((await record(3)).role, 'operator')
      assert.equal((await record(4)).is_active, 1)
      assert.equal((await request('/users/1', superCookie, 'PATCH', { role: 'operator' })).status, 409)
      assert.equal((await request('/users/1', superCookie, 'PATCH', { isActive: false })).status, 409)
    })

    await t.test('resetting an ordinary password hashes it and rejects old password and existing sessions', async () => {
      const newPassword = 'New-operator#12345'
      assert.equal((await request('/users/3', adminCookie, 'PATCH', { password: newPassword })).status, 200)
      const stored = await record(3)
      assert.notEqual(stored.password_hash, newPassword)
      assert.ok(await argon2.verify(stored.password_hash, newPassword))
      assert.equal((await request('/private', operatorCookie)).status, 401)
      assert.equal((await request('/auth/me', operatorCookie)).status, 401)
      assert.equal((await request('/auth/login', null, 'POST', { username: 'operator', password: initialPassword })).status, 401)
      const fresh = await login('operator', newPassword)
      assert.equal((await request('/private', fresh)).status, 200)
    })

    await t.test('own password change keeps the current session and revokes other logins', async () => {
      const anotherLogin = await login('admin')
      assert.equal((await request('/users/2', adminCookie, 'PATCH', { password: 'Own-password#12345' })).status, 200)
      assert.equal((await request('/auth/me', adminCookie)).status, 200)
      assert.equal((await request('/admin-only', adminCookie)).status, 200)
      assert.equal((await request('/private', anotherLogin)).status, 401)
    })

    await t.test('super administrators change roles/status/passwords while stale privileges are rejected', async () => {
      const oldAdmin = await login('other_admin')
      assert.equal((await request('/users/4', superCookie, 'PATCH', { role: 'operator' })).status, 200)
      assert.equal((await request('/admin-only', oldAdmin)).status, 401)
      const freshOperator = await login('other_admin')
      assert.equal((await request('/users', freshOperator)).status, 403)
      assert.equal((await request('/users/4', adminCookie, 'PATCH', { isActive: false })).status, 200)
      assert.equal((await request('/private', freshOperator)).status, 401)
      assert.equal((await request('/auth/login', null, 'POST', { username: 'other_admin', password: initialPassword })).status, 401)
      assert.equal((await request('/users/4', adminCookie, 'PATCH', { isActive: true })).status, 200)
      assert.equal((await request('/users/5', superCookie, 'PATCH', { password: 'Another-super#12345' })).status, 200)
      assert.ok(await argon2.verify((await record(5)).password_hash, 'Another-super#12345'))
    })

    await t.test('a failed transaction leaves profile and password/session version unchanged', async () => {
      const before = await record(3), get = database.getConnection
      database.getConnection = async () => {
        const connection = await get.call(database)
        const commit = connection.commit.bind(connection), release = connection.release.bind(connection)
        connection.commit = async () => { throw new Error('commit blocked') }
        connection.release = () => { connection.commit = commit; connection.release = release; release() }
        return connection
      }
      try {
        assert.equal((await request('/users/3', adminCookie, 'PATCH', { position: '不能提交', password: 'Rolled-back#12345' })).status, 500)
        assert.equal((await request('/users', adminCookie, 'POST', { username: 'rollback_user', password: 'Rolled-back#12345' })).status, 500)
      } finally { database.getConnection = get }
      assert.deepEqual(await record(3), before)
      assert.equal((await pool.query('SELECT COUNT(*) total FROM users WHERE username = ?', ['rollback_user']))[0][0].total, 0)
    })

    await t.test('registration remains an operator account and never accepts client-supplied privileges', async () => {
      const response = await request('/auth/register', null, 'POST', { username: 'new_user', password: initialPassword, role: 'super_admin' })
      assert.equal(response.status, 201)
      const { user } = await response.json()
      assert.equal(user.role, 'operator')
      assert.equal(user.position, null)
    })

    await t.test('both administrator roles create users without replacing their current login', async () => {
      const fields = { username: '  Created_Operator  ', password: 'Created-user#123', displayName: '新同事', position: '运营助理', department: '淘宝部', phone: '13800138000', email: 'created@example.com' }
      const response = await request('/users', adminCookie, 'POST', fields)
      assert.equal(response.status, 201)
      const { user } = await response.json()
      assert.equal(user.username, 'created_operator')
      assert.equal(user.role, 'operator')
      assert.equal(user.position, fields.position)
      assert.equal(user.department, fields.department)
      assert.ok(!('password' in user) && !('password_hash' in user))
      assert.ok(await argon2.verify((await record(user.id)).password_hash, fields.password))
      assert.equal((await (await request('/auth/me', adminCookie)).json()).user.id, '2')
      const fresh = await login(user.username, fields.password)
      assert.equal((await request('/private', fresh)).status, 200)
      for (const role of ['admin', 'super_admin']) {
        const result = await request('/users', superCookie, 'POST', { username: 'created_' + role, password: 'Created-role#123', role })
        assert.equal(result.status, 201)
        assert.equal((await result.json()).user.role, role)
      }
      assert.equal((await (await request('/auth/me', superCookie)).json()).user.id, '1')
    })

    await t.test('user creation rejects duplicate names, escalation, invalid input and unauthorized requests', async () => {
      const fields = { username: 'never_created', password: 'Strong-password#123' }
      const operator = await login('new_user')
      assert.equal((await request('/users', null, 'POST', fields)).status, 401)
      assert.equal((await request('/users', operator, 'POST', fields)).status, 403)
      assert.equal((await request('/users', adminCookie, 'POST', fields, 'https://invalid.example')).status, 403)
      for (const role of ['admin', 'super_admin']) assert.equal((await request('/users', adminCookie, 'POST', { ...fields, role })).status, 403)
      for (const payload of [{ username: 'xx', password: fields.password }, { username: fields.username },
        { ...fields, password: 'x' }, { ...fields, email: 'bad' }, { ...fields, session_version: 0 }]) {
        assert.equal((await request('/users', adminCookie, 'POST', payload)).status, 400)
      }
      assert.equal((await request('/users', adminCookie, 'POST', { ...fields, username: 'CREATED_OPERATOR' })).status, 409)
      const concurrent = await Promise.all([request('/users', adminCookie, 'POST', { ...fields, username: 'concurrent_user' }), request('/users', adminCookie, 'POST', { ...fields, username: 'concurrent_user' })])
      assert.deepEqual(concurrent.map((response) => response.status).sort(), [201, 409])
      assert.equal((await pool.query('SELECT COUNT(*) total FROM users WHERE username = ?', [fields.username]))[0][0].total, 0)
    })
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve))
    database.query = original.query; database.execute = original.execute; database.getConnection = original.getConnection
    redisClient.get = original.get; redisClient.del = original.del; redisClient.eval = original.eval
    if (pool) await pool.end()
    if (created) await original.query.call(database, 'DROP DATABASE `' + schema + '`')
    await database.end()
  }
})
