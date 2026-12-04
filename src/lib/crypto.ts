const encoder = new TextEncoder()
const decoder = new TextDecoder()

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i])
  return btoa(bin)
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function hasSubtle(): boolean {
  return typeof crypto !== 'undefined' && Boolean(crypto.subtle)
}

export async function sha256Hex(input: string): Promise<string> {
  if (hasSubtle()) {
    const hash = await crypto.subtle.digest('SHA-256', encoder.encode(input))
    return toHex(new Uint8Array(hash))
  }
  // Fallback FNV-1a 64-bit-ish hash when crypto.subtle is unavailable (e.g. non-HTTPS local test)
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

export async function deriveRoomSecret(room: string, pin = ''): Promise<{ topicHash: string; key: CryptoKey | null }> {
  const normalized = `esmeh-v2:${room.trim().toLowerCase()}:${pin.trim()}`
  const topicHash = (await sha256Hex(`topic:${normalized}`)).slice(0, 32)

  if (!hasSubtle()) {
    return { topicHash, key: null }
  }

  // PBKDF2-HMAC-SHA256 (100k iterations) strengthens short PIN + room secrets against offline guessing
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(normalized),
    'PBKDF2',
    false,
    ['deriveBits']
  )
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: encoder.encode('esmeh-pbkdf2-v2-salt'),
      iterations: 100_000,
      hash: 'SHA-256'
    },
    baseKey,
    256
  )
  const key = await crypto.subtle.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
  return { topicHash, key }
}

export async function encryptJson(obj: unknown, key: CryptoKey | null): Promise<string> {
  const plain = JSON.stringify(obj)
  if (!key || !hasSubtle()) return plain
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plain))
  return `enc1:${toBase64(iv)}.${toBase64(new Uint8Array(cipher))}`
}

export async function decryptJson<T = unknown>(payload: string, key: CryptoKey | null): Promise<T | null> {
  try {
    if (payload.startsWith('enc1:')) {
      if (!key || !hasSubtle()) return null
      const rest = payload.slice(5)
      const dot = rest.indexOf('.')
      if (dot < 0) return null
      const iv = fromBase64(rest.slice(0, dot))
      const data = fromBase64(rest.slice(dot + 1))
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        data as BufferSource
      )
      return JSON.parse(decoder.decode(plainBuf)) as T
    }
    return JSON.parse(payload) as T
  } catch {
    return null
  }
}
