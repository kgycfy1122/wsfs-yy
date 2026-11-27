import { config } from '../config.js'

export const hashOptions = { type: 2, memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const

export function validPasswordLength(password: string): boolean {
  const length = Array.from(password).length
  return length >= config.passwordMinLength && length <= 128 && Buffer.byteLength(password, 'utf8') <= 1024
}
