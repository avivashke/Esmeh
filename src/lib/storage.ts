export type AppRole = 'device' | 'viewer'
export type SensitivityLevel = 'off' | 'low' | 'medium' | 'high'
export type VideoQuality = 'low' | 'hd'

export interface CustomTurnConfig {
  url: string
  username: string
  credential: string
}

export interface EsmehSettings {
  room: string
  pin: string
  role: AppRole
  configured: boolean
  autoEnter: boolean
  ntfyTopic: string
  sensitivity: SensitivityLevel
  quality: VideoQuality
  facingMode: 'environment' | 'user'
  speakerBoost: number
  customTurn?: CustomTurnConfig
  lawfulMonitoringConsent?: boolean
}

const STORAGE_KEY = 'esmeh-settings-v2'
const CONSENT_KEY = 'esmeh-privacy-consent-v1'

function randomChars(alphabet: string, len: number): string {
  const bytes = new Uint8Array(len)
  crypto.getRandomValues(bytes)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i] % alphabet.length]
  }
  return out
}

export function generateRoomCode(): string {
  // >= 48 bits cryptographic entropy using unambiguous uppercase alphanumeric characters
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  return `ESMEH-${randomChars(alphabet, 5)}-${randomChars(alphabet, 5)}`
}

export function generateNtfyTopic(room: string): string {
  const clean = room.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'dog'
  const hex = randomChars('0123456789abcdef', 12)
  return `esmeh-${clean}-${hex}`
}

export function isValidSnapshotDataUri(uri: unknown): uri is string {
  return typeof uri === 'string' && uri.length < 60_000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(uri)
}

export function readRoomParamsFromLocation(searchParams: URLSearchParams): {
  room: string | null
  pin: string | null
  ntfy: string | null
} {
  const hashRaw = typeof window !== 'undefined' ? window.location.hash.replace(/^#/, '') : ''
  const hashParams = new URLSearchParams(hashRaw)
  return {
    room: hashParams.get('room') || searchParams.get('room'),
    pin: hashParams.get('pin') ?? searchParams.get('pin'),
    ntfy: hashParams.get('ntfy') || searchParams.get('ntfy')
  }
}

export function clearAllEsmehLocalData(): void {
  try {
    localStorage.removeItem(STORAGE_KEY)
    localStorage.removeItem('esmeh-room')
    localStorage.removeItem(CONSENT_KEY)
    sessionStorage.clear()
  } catch {
    // ignore
  }
}

export function loadSettings(): EsmehSettings {
  const legacyRoom = typeof localStorage !== 'undefined' ? localStorage.getItem('esmeh-room') : null
  const defaults: EsmehSettings = {
    room: legacyRoom || generateRoomCode(),
    pin: '',
    role: 'viewer',
    configured: false,
    autoEnter: false,
    ntfyTopic: '',
    sensitivity: 'medium',
    quality: 'hd',
    facingMode: 'environment',
    speakerBoost: 1.5,
    lawfulMonitoringConsent: false
  }

  if (typeof localStorage === 'undefined') return defaults

  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(defaults))
      return defaults
    }
    const parsed = JSON.parse(raw) as Partial<EsmehSettings>
    return {
      ...defaults,
      ...parsed,
      room: (parsed.room || defaults.room).trim()
    }
  } catch {
    return defaults
  }
}

export function saveSettings(patch: Partial<EsmehSettings>): EsmehSettings {
  const current = loadSettings()
  const next: EsmehSettings = {
    ...current,
    ...patch,
    room: (patch.room ?? current.room).trim() || current.room
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    localStorage.setItem('esmeh-room', next.room)
  } catch {
    // ignore storage quota errors
  }
  return next
}

export function buildViewerPairingUrl(opts: { room: string; pin?: string; ntfyTopic?: string }): string {
  const base = typeof window !== 'undefined' ? window.location.origin : ''
  const params = new URLSearchParams()
  params.set('room', opts.room)
  if (opts.pin) params.set('pin', opts.pin)
  if (opts.ntfyTopic) params.set('ntfy', opts.ntfyTopic)
  // Pass pairing secrets via URL fragment so PIN/room are never sent in HTTP requests or Referer logs
  return `${base}/viewer#${params.toString()}`
}
