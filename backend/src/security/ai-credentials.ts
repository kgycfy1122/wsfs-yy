import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { config } from '../config.js'

const encryptionKey = Buffer.from(config.aiCredentialEncryptionKey, 'hex')

export interface EncryptedCredential {
  ciphertext: string
  iv: string
  authTag: string
}

export function encryptAiCredential(value: string): EncryptedCredential {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])

  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
  }
}

export function decryptAiCredential(credential: EncryptedCredential): string {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey,
    Buffer.from(credential.iv, 'base64'),
  )
  decipher.setAuthTag(Buffer.from(credential.authTag, 'base64'))
  return Buffer.concat([
    decipher.update(Buffer.from(credential.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8')
}
