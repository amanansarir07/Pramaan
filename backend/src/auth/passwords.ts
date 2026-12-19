import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const cost = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }
const format = 'scrypt-131072-8-1'
let running = 0

export class PasswordBusy extends Error {}

function derive(password: string, salt: Buffer) {
  if (running >= 2) throw new PasswordBusy()
  running += 1
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, cost, (error, hash) => {
      if (error) reject(error)
      else resolve(hash)
    })
  }).finally(() => { running -= 1 })
}

export function validNewPassword(password: unknown): password is string {
  return typeof password === 'string' && password.trim().length > 0
    && Array.from(password).length >= 12 && Buffer.byteLength(password) <= 256
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  const hash = await derive(password, salt)
  return [format, salt.toString('hex'), hash.toString('hex')].join('$')
}

export async function verifyPassword(password: string, encoded?: string) {
  const [version, salt, hash] = encoded?.split('$') ?? []
  const stored = version === format && /^[a-f0-9]{32}$/u.test(salt ?? '') && /^[a-f0-9]{128}$/u.test(hash ?? '')
  const expected = stored ? Buffer.from(hash, 'hex') : Buffer.alloc(64)
  const result = await derive(password, stored ? Buffer.from(salt, 'hex') : Buffer.alloc(16))
  return timingSafeEqual(expected, result) && stored
}
