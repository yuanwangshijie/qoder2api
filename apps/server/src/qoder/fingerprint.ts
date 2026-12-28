import { createHash } from 'node:crypto'

function md5Hex(text: string): string {
  return createHash('md5').update(text, 'utf8').digest('hex')
}

export function deriveId(uid: string, salt: string): string {
  let h = md5Hex(`${salt}:${uid || 'anonymous'}`)
  h = `${h.slice(0, 12)}4${h.slice(13, 16)}a${h.slice(17)}`
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

export function deriveMachineToken(uid: string): string {
  const digest = createHash('sha512').update(`machinetoken:${uid || 'anonymous'}`, 'utf8').digest('base64url')
  return digest.slice(0, 43)
}

export function deriveMachineType(uid: string): string {
  return deriveId(uid, 'machinetype').replace(/-/g, '').slice(0, 18)
}

export function deriveHostname(uid: string): string {
  return `DESKTOP-${md5Hex(`hostname:${uid || 'anonymous'}`).slice(0, 7).toUpperCase()}`
}

export function machineOs(): string {
  const raw = (process.env.QD_COSY_MACHINE_OS || '').trim()
  if (raw) return raw
  return process.platform === 'win32' ? 'x86_64_win32' : 'x86_64_linux'
}
