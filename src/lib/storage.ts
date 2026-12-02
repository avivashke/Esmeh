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
}

const STORAGE_KEY = 'esmeh-settings-v2'

export function generateRoomCode(): string {
  const digits = Math.floor(1000 + Math.random() * 9000)
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const a = letters[Math.floor(Math.random() * letters.length)]
  const b = letters[Math.floor(Math.random() * letters.length)]
  return `ESMEH-${a}${b}${digits}`
}

export function generateNtfyTopic(room: string): string {
  const clean = room.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 10) || 'dog'
  const rand = Math.random().toString(36).slice(2, 8)
  return `esmeh-${clean}-${rand}`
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
    speakerBoost: 1.5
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
  return `${base}/viewer?${params.toString()}`
}
