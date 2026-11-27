import { apiRequest } from './client'
import type { AuthUser } from '../auth/session'

export interface ManagedUser extends AuthUser {
  isActive: boolean
  displayName: string | null
  position: string | null
  department: string | null
  phone: string | null
  email: string | null
  createdAt: string
  updatedAt: string
}

export const roleOptions = [
  { value: 'operator', label: '运营人员' }, { value: 'admin', label: '管理员' }, { value: 'super_admin', label: '超级管理员' },
]
export const roleName = (role: string) => roleOptions.find((option) => option.value === role)?.label ?? role

export function fetchUsers() {
  return apiRequest<{ users: ManagedUser[], passwordMinLength: number }>('users')
}

export function saveUser(id: string, fields: Record<string, string | boolean | null>) {
  return apiRequest<{ user: ManagedUser }>(`users/${id}`, { method: 'PATCH', body: JSON.stringify(fields) })
}

export function createUser(fields: Record<string, string | boolean | null>) {
  return apiRequest<{ user: ManagedUser }>('users', { method: 'POST', body: JSON.stringify(fields) })
}
