import { shallowRef } from 'vue'
import { ApiError, apiRequest } from '../api/client'

export interface AuthUser {
  id: string
  username: string
  role: string
  displayName?: string | null
  position?: string | null
  department?: string | null
  phone?: string | null
  email?: string | null
}

interface AuthResponse {
  user: AuthUser
}

export const currentUser = shallowRef<AuthUser | null>(null)

let sessionChecked = false
let sessionCheck: Promise<AuthUser | null> | null = null

function jsonRequest(method: 'POST', body: Record<string, string>): RequestInit {
  return { method, body: JSON.stringify(body) }
}

export async function loadCurrentUser(): Promise<AuthUser | null> {
  if (sessionChecked) return currentUser.value
  if (sessionCheck) return sessionCheck

  sessionCheck = apiRequest<AuthResponse>('auth/me')
    .then(({ user }) => {
      currentUser.value = user
      sessionChecked = true
      return user
    })
    .catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        currentUser.value = null
        sessionChecked = true
        return null
      }
      throw error
    })
    .finally(() => {
      sessionCheck = null
    })

  return sessionCheck
}

export async function loginWithPassword(username: string, password: string): Promise<AuthUser> {
  const { user } = await apiRequest<AuthResponse>(
    'auth/login',
    jsonRequest('POST', { username, password }),
  )
  currentUser.value = user
  sessionChecked = true
  return user
}

export async function registerWithPassword(username: string, password: string): Promise<AuthUser> {
  const { user } = await apiRequest<AuthResponse>(
    'auth/register',
    jsonRequest('POST', { username, password }),
  )
  currentUser.value = user
  sessionChecked = true
  return user
}

export async function logoutCurrentUser(): Promise<void> {
  await apiRequest<void>('auth/logout', { method: 'POST' })
  currentUser.value = null
  sessionChecked = true
}
