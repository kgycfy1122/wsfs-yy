import argon2 from 'argon2'
import type { ResultSetHeader, RowDataPacket } from 'mysql2'
import { database } from './db.js'
import { config } from './config.js'
import { hashOptions, validPasswordLength } from './security/passwords.js'

export interface UserRecord extends RowDataPacket {
  id: string
  username: string
  role: string
  is_active: number
  session_version: number
  display_name: string | null
  position: string | null
  department: string | null
  phone: string | null
  email: string | null
  created_at: Date | string
  updated_at: Date | string
}

export const userColumns = 'CAST(id AS CHAR) AS id, username, role, is_active, session_version, display_name, position, department, phone, email, created_at, updated_at'
export const isAdminRole = (role: string) => role === 'admin' || role === 'super_admin'

export function publicUser(user: UserRecord) {
  return { id: String(user.id), username: user.username, role: user.role, isActive: user.is_active === 1,
    displayName: user.display_name ?? null, position: user.position ?? null, department: user.department ?? null,
    phone: user.phone ?? null, email: user.email ?? null, createdAt: user.created_at, updatedAt: user.updated_at }
}

export class UserManagementError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const username = value.trim().toLowerCase()
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) ? username : null
}

const profileFields = { displayName: 'display_name', position: 'position', department: 'department', phone: 'phone', email: 'email' } as const
interface UserUpdate {
  profile: Array<[string, string | null]>
  role?: string
  isActive?: boolean
  password?: string
}

export function parseUserUpdate(value: unknown): UserUpdate {
  const invalid = (message: string): never => { throw new UserManagementError(400, 'INVALID_USER_UPDATE', message) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid('请提交有效的用户资料。')
  const body = value as Record<string, unknown>
  const allowed = new Set([...Object.keys(profileFields), 'role', 'isActive', 'password'])
  if (Object.keys(body).some((key) => !allowed.has(key))) return invalid('包含不允许修改的字段。')
  const result: UserUpdate = { profile: [] }
  for (const [key, column] of Object.entries(profileFields)) {
    if (!(key in body)) continue
    const raw = body[key]
    if (raw !== null && typeof raw !== 'string') return invalid('基础资料需填写文本。')
    const text = typeof raw === 'string' ? raw.trim() : ''
    const max = key === 'email' ? 254 : key === 'phone' ? 32 : 80
    if (Array.from(text).length > max || /[\u0000-\u001f\u007f]/.test(text)) return invalid(`资料内容过长或包含无效字符（最多${max}字）。`)
    if (key === 'email' && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return invalid('请输入有效的邮箱地址。')
    if (key === 'phone' && text && !/^[+\d][\d\s()+.-]{2,31}$/.test(text)) return invalid('请输入有效的手机号或联系电话。')
    result.profile.push([column, text || null])
  }
  if ('role' in body) {
    if (typeof body.role !== 'string' || !['operator', 'admin', 'super_admin'].includes(body.role)) return invalid('请选择有效的账号角色。')
    result.role = body.role
  }
  if ('isActive' in body) {
    if (typeof body.isActive !== 'boolean') return invalid('账号状态无效。')
    result.isActive = body.isActive
  }
  if ('password' in body) {
    if (typeof body.password !== 'string' || !validPasswordLength(body.password)) return invalid(`密码长度需为${config.passwordMinLength}至128个字符。`)
    result.password = body.password
  }
  if (!Object.keys(body).length) return invalid('没有需要修改的资料。')
  return result
}

export function parseUserCreate(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UserManagementError(400, 'INVALID_USER', '请填写用户资料。')
  const { username: rawUsername, ...fields } = value as Record<string, unknown>
  const username = normalizeUsername(rawUsername)
  if (!username) throw new UserManagementError(400, 'INVALID_USERNAME', '账号需为3至32位字母、数字、点、下划线或短横线。')
  const update = parseUserUpdate(fields)
  if (update.password === undefined) throw new UserManagementError(400, 'PASSWORD_REQUIRED', '请填写初始密码。')
  return { username, update, password: update.password }
}

export async function createManagedUser(actorId: string, sessionVersion: number, input: ReturnType<typeof parseUserCreate>) {
  const passwordHash = await argon2.hash(input.password, hashOptions)
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    const [actors] = await connection.query<UserRecord[]>(`SELECT ${userColumns} FROM users WHERE id = ? FOR UPDATE`, [actorId])
    const actor = actors[0]
    if (!actor || actor.is_active !== 1 || Number(actor.session_version) !== sessionVersion) throw new UserManagementError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。')
    if (!isAdminRole(actor.role)) throw new UserManagementError(403, 'ADMIN_REQUIRED', '仅管理员可以创建用户。')
    const role = input.update.role ?? 'operator'
    if (actor.role !== 'super_admin' && role !== 'operator') throw new UserManagementError(403, 'SUPER_ADMIN_REQUIRED', '仅超级管理员可以创建管理员账号。')
    const fields: Array<[string, string | number | null]> = [
      ['username', input.username], ['password_hash', passwordHash], ['role', role],
      ['is_active', Number(input.update.isActive ?? true)], ...input.update.profile,
    ]
    const [result] = await connection.query<ResultSetHeader>(`INSERT INTO users (${fields.map(([field]) => '`' + field + '`').join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`, fields.map(([, value]) => value))
    const [saved] = await connection.query<UserRecord[]>(`SELECT ${userColumns} FROM users WHERE id = ?`, [String(result.insertId)])
    await connection.commit()
    return publicUser(saved[0]!)
  } catch (error) {
    await connection.rollback()
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ER_DUP_ENTRY') {
      throw new UserManagementError(409, 'USERNAME_TAKEN', '该账号已存在。')
    }
    throw error
  } finally { connection.release() }
}

export async function updateManagedUser(actorId: string, sessionVersion: number, targetId: string, update: UserUpdate) {
  const passwordHash = update.password === undefined ? undefined : await argon2.hash(update.password, hashOptions)
  const connection = await database.getConnection()
  try {
    await connection.beginTransaction()
    // Lock actor and target together so a concurrent demotion cannot authorize a stale request.
    const [rows] = await connection.query<UserRecord[]>(`SELECT ${userColumns} FROM users WHERE id IN (?, ?) ORDER BY id FOR UPDATE`, [actorId, targetId])
    const actor = rows.find((user) => String(user.id) === actorId)
    const target = rows.find((user) => String(user.id) === targetId)
    if (!actor || actor.is_active !== 1 || Number(actor.session_version) !== sessionVersion) throw new UserManagementError(401, 'UNAUTHENTICATED', '登录已失效，请重新登录。')
    if (!isAdminRole(actor.role)) throw new UserManagementError(403, 'ADMIN_REQUIRED', '仅管理员可以修改用户资料。')
    if (!target) throw new UserManagementError(404, 'USER_NOT_FOUND', '用户不存在。')
    const own = actorId === targetId
    if (update.role !== undefined && actor.role !== 'super_admin') throw new UserManagementError(403, 'SUPER_ADMIN_REQUIRED', '仅超级管理员可以修改账号角色。')
    if (own && update.role !== undefined && update.role !== actor.role) throw new UserManagementError(409, 'SELF_ROLE_CHANGE', '不能修改自己的账号角色。')
    if (own && update.isActive === false) throw new UserManagementError(409, 'SELF_DISABLE', '不能停用当前登录账号。')
    if (actor.role !== 'super_admin' && target.role !== 'operator') {
      if ((passwordHash !== undefined && !own) || (update.isActive !== undefined && update.isActive !== (target.is_active === 1))) {
        throw new UserManagementError(403, 'SUPER_ADMIN_REQUIRED', '其他管理员的密码和账号状态仅允许超级管理员修改。')
      }
    }
    const fields: Array<[string, string | number | null]> = [...update.profile]
    if (update.role !== undefined) fields.push(['role', update.role])
    if (update.isActive !== undefined) fields.push(['is_active', Number(update.isActive)])
    if (passwordHash !== undefined) fields.push(['password_hash', passwordHash])
    const changedSecurity = passwordHash !== undefined || (update.role !== undefined && update.role !== target.role)
      || (update.isActive !== undefined && update.isActive !== (target.is_active === 1))
    await connection.query(`UPDATE users SET ${fields.map(([field]) => '`' + field + '` = ?').join(', ')}${changedSecurity ? ', session_version = session_version + 1' : ''} WHERE id = ?`, [...fields.map(([, entry]) => entry), targetId])
    const [saved] = await connection.query<UserRecord[]>(`SELECT ${userColumns} FROM users WHERE id = ?`, [targetId])
    await connection.commit()
    return { user: publicUser(saved[0]!), sessionVersion: Number(saved[0]!.session_version), own }
  } catch (error) { await connection.rollback(); throw error } finally { connection.release() }
}
