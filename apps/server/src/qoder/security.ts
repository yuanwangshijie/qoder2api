import { createHash, randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto'

export function scryptHash(password: string): string {
  const salt = randomBytes(16).toString('hex')
  const derived = scryptSync(password, salt, 32).toString('hex')
  return `scrypt$${salt}$${derived}`
}

function legacyCompare(stored: string, password: string): boolean {
  const i = stored.indexOf(':')
  if (i <= 0) return false
  return safeEqualString(stored.slice(i + 1), password)
}

export function verifyPassword(stored: string, password: string): boolean {
  if (stored.startsWith('scrypt$')) {
    const [, salt, expected] = stored.split('$')
    if (!salt || !expected) return false
    const actual = scryptSync(password, salt, 32).toString('hex')
    return safeEqualHex(actual, expected)
  }
  return legacyCompare(stored, password)
}

export function safeEqualString(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8')
  const bb = Buffer.from(b, 'utf8')
  if (ab.length !== bb.length) return false
  return timingSafeEqual(ab, bb)
}

export function safeEqualHex(a: string, b: string): boolean {
  try {
    const ab = Buffer.from(a, 'hex')
    const bb = Buffer.from(b, 'hex')
    if (ab.length !== bb.length) return false
    return timingSafeEqual(ab, bb)
  } catch {
    return false
  }
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function hmacSha256(secret: string, text: string): string {
  return createHmac('sha256', secret).update(text, 'utf8').digest('base64url')
}

export function randomId(bytes = 18): string {
  return randomBytes(bytes).toString('base64url')
}

export function generateApiKey(): string {
  return `q2a-${randomBytes(24).toString('base64url')}`
}

export function keyPrefix(key: string): string {
  return sha256(key).slice(0, 8)
}

export function generateSessionSecret(): string {
  return randomBytes(32).toString('base64url')
}

export function constantTimeEqual(a: string, b: string): boolean {
  return safeEqualString(a, b)
}
