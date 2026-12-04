import { deriveRoomSecret, encryptJson, decryptJson } from './crypto'
import { MqttWsClient } from './mqttWs'
import type { SensitivityLevel, VideoQuality } from './storage'

export interface DogAlert {
  id: number
  kind: 'loud' | 'bark' | 'whine' | 'howl' | string
  message: string
  level?: number
  timestamp: number
  snapshot?: string
}

export interface DeviceTelemetry {
  batteryLevel?: number // 0..100
  charging?: boolean
  audioLevel?: number // 0..100
  facingMode?: 'environment' | 'user'
  quality?: VideoQuality
  sensitivity?: SensitivityLevel
  dimmed?: boolean
  talkingPeer?: string | null
  hasWakeLock?: boolean
}

export type RemoteCommand =
  | { action: 'switch-camera' }
  | { action: 'set-quality'; quality: VideoQuality }
  | { action: 'set-sensitivity'; sensitivity: SensitivityLevel }
  | { action: 'toggle-dim' }
  | { action: 'request-offer' }

export type SignalingTransport = 'cloudflare-do' | 'mqtt-encrypted' | 'custom-ws'

export type SignalMsg =
  | { type: 'ready'; transport: SignalingTransport }
  | { type: 'disconnected' }
  | { type: 'peer-joined'; peerId: string; role: 'device' | 'viewer' }
  | { type: 'peer-left'; peerId: string; role?: 'device' | 'viewer' }
  | { type: 'offer'; from: string; to?: string; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; from: string; to?: string; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; from: string; to?: string; candidate: RTCIceCandidateInit }
  | { type: 'alert'; from: string; id: number; kind: string; message: string; level?: number; timestamp: number; snapshot?: string }
  | { type: 'alert-history'; alerts: DogAlert[] }
  | { type: 'clear-alerts'; from?: string }
  | { type: 'talk-state'; from: string; active: boolean }
  | { type: 'cmd'; from: string; to?: string; command: RemoteCommand }
  | { type: 'telemetry'; from: string; data: DeviceTelemetry }

export type SignalHandler = (msg: SignalMsg) => void

export class SignalingClient {
  private ws: WebSocket | null = null
  private mqtt: MqttWsClient | null = null
  private handlers = new Set<SignalHandler>()
  private room: string
  private pin: string
  private role: 'device' | 'viewer'
  private peerId: string
  private customUrl: string
  private reconnectTimer: number | null = null
  private pingTimer: number | null = null
  private presenceTimer: number | null = null
  private closed = false
  private transport: SignalingTransport = 'cloudflare-do'
  private topicPrefix = ''
  private aesKey: CryptoKey | null = null
  private knownPeers = new Map<string, { role: 'device' | 'viewer'; lastSeen: number }>()

  constructor(opts: { url?: string; room: string; pin?: string; role: 'device' | 'viewer' }) {
    this.customUrl = (opts.url || '').replace(/\/$/, '')
    this.room = opts.room.trim()
    this.pin = (opts.pin || '').trim()
    this.role = opts.role
    this.peerId = `${opts.role}-${Math.random().toString(36).slice(2, 10)}`
  }

  get id() {
    return this.peerId
  }

  get activeTransport() {
    return this.transport
  }

  on(handler: SignalHandler) {
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }

  private emit(msg: SignalMsg) {
    for (const h of this.handlers) {
      try {
        h(msg)
      } catch {
        // isolate listener errors
      }
    }
  }

  async connect() {
    this.closed = false
    if (this.customUrl) {
      this.transport = 'custom-ws'
      this.connectDirectWs(this.customUrl)
      return
    }

    // Auto-detect whether Cloudflare Worker + Durable Object backend is active
    let hasDoBackend = false
    try {
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), 3000)
      const res = await fetch('/api/health', { signal: controller.signal, cache: 'no-store' })
      window.clearTimeout(timer)
      if (res.ok) {
        const data = (await res.json()) as { backend?: string }
        if (data.backend === 'cloudflare-do') {
          hasDoBackend = true
        }
      }
    } catch {
      // treat as static pages or offline
    }

    if (this.closed) return

    if (hasDoBackend) {
      this.transport = 'cloudflare-do'
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      await this.connectDirectWs(`${proto}//${window.location.host}`)
    } else {
      this.transport = 'mqtt-encrypted'
      await this.connectMqttFallback()
    }
  }

  private async connectDirectWs(base: string) {
    if (this.closed) return
    const wsBase = base.replace(/^http/, 'ws')
    // Derive opaque room hash so neither room code nor PIN appears in WebSocket URLs or logs
    const { topicHash } = await deriveRoomSecret(this.room, this.pin)
    if (this.closed) return
    const wsUrl = `${wsBase}/room/${encodeURIComponent(topicHash)}?role=${this.role}&peerId=${encodeURIComponent(this.peerId)}`

    const ws = new WebSocket(wsUrl)
    this.ws = ws

    ws.onopen = () => {
      if (this.closed) return
      this.emit({ type: 'ready', transport: this.transport })
      this.startWsPing()
    }

    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string' || ev.data === 'pong') return
      try {
        const msg = JSON.parse(ev.data) as SignalMsg
        this.emit(msg)
      } catch {
        // ignore invalid frames
      }
    }

    ws.onclose = () => {
      this.stopWsPing()
      if (!this.closed) {
        this.emit({ type: 'disconnected' })
        this.reconnectTimer = window.setTimeout(() => void this.connectDirectWs(base), 2000)
      }
    }

    ws.onerror = () => {
      try {
        ws.close()
      } catch {
        // ignore
      }
    }
  }

  private startWsPing() {
    this.stopWsPing()
    this.pingTimer = window.setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send('ping')
        } catch {
          // ignore
        }
      }
    }, 25000)
  }

  private stopWsPing() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private async connectMqttFallback() {
    if (this.closed) return
    const { topicHash, key } = await deriveRoomSecret(this.room, this.pin)
    if (this.closed) return

    this.topicPrefix = `esmeh/v2/${topicHash}`
    this.aesKey = key

    const presenceTopic = `${this.topicPrefix}/presence/${this.peerId}`
    const signalTopic = `${this.topicPrefix}/signal`
    const offlineWill = await encryptJson({ online: false, peerId: this.peerId, role: this.role }, this.aesKey)

    this.mqtt = new MqttWsClient({
      clientId: `esmeh_${this.peerId}_${Math.random().toString(36).slice(2, 6)}`,
      will: { topic: presenceTopic, payload: offlineWill, retain: true },
      subscribeTopics: [`${this.topicPrefix}/presence/+`, signalTopic],
      onConnect: async () => {
        if (this.closed) return
        const onlinePayload = await encryptJson(
          { online: true, peerId: this.peerId, role: this.role, ts: Date.now() },
          this.aesKey
        )
        this.mqtt?.publish(presenceTopic, onlinePayload, true)
        this.emit({ type: 'ready', transport: 'mqtt-encrypted' })

        // Periodic presence refresh + stale peer eviction
        if (this.presenceTimer !== null) window.clearInterval(this.presenceTimer)
        this.presenceTimer = window.setInterval(async () => {
          if (!this.mqtt?.isConnected) return
          const beat = await encryptJson(
            { online: true, peerId: this.peerId, role: this.role, ts: Date.now() },
            this.aesKey
          )
          this.mqtt.publish(presenceTopic, beat, true)

          const now = Date.now()
          for (const [id, info] of this.knownPeers) {
            if (now - info.lastSeen > 50000) {
              this.knownPeers.delete(id)
              this.emit({ type: 'peer-left', peerId: id, role: info.role })
            }
          }
        }, 18000)
      },
      onMessage: async (topic, payload, retain) => {
        if (this.closed) return
        if (topic.startsWith(`${this.topicPrefix}/presence/`)) {
          const data = await decryptJson<{ online: boolean; peerId: string; role: 'device' | 'viewer'; ts?: number }>(
            payload,
            this.aesKey
          )
          if (!data || !data.peerId || data.peerId === this.peerId) return

          // Ignore very stale retained presence (> 65s old)
          if (data.online && retain && data.ts && Date.now() - data.ts > 65000) {
            return
          }

          if (data.online) {
            const alreadyKnown = this.knownPeers.has(data.peerId)
            this.knownPeers.set(data.peerId, { role: data.role, lastSeen: Date.now() })
            if (!alreadyKnown) {
              this.emit({ type: 'peer-joined', peerId: data.peerId, role: data.role })
            }
          } else {
            if (this.knownPeers.has(data.peerId)) {
              this.knownPeers.delete(data.peerId)
              this.emit({ type: 'peer-left', peerId: data.peerId, role: data.role })
            }
          }
          return
        }

        if (topic === signalTopic) {
          const msg = await decryptJson<SignalMsg & { from?: string; to?: string }>(payload, this.aesKey)
          if (!msg || msg.from === this.peerId) return
          if (msg.to && msg.to !== this.peerId) return
          this.emit(msg)
        }
      },
      onClose: () => {
        if (!this.closed) {
          this.emit({ type: 'disconnected' })
        }
      }
    })

    this.mqtt.connect()
  }

  send(msg: Record<string, unknown>) {
    const envelope = { ...msg, from: this.peerId }
    if (this.transport === 'mqtt-encrypted') {
      if (!this.mqtt?.isConnected) return
      void encryptJson(envelope, this.aesKey).then((encrypted) => {
        this.mqtt?.publish(`${this.topicPrefix}/signal`, encrypted, false)
      })
      return
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify(envelope))
  }

  close() {
    this.closed = true
    this.stopWsPing()
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.presenceTimer !== null) {
      window.clearInterval(this.presenceTimer)
      this.presenceTimer = null
    }
    if (this.mqtt) {
      if (this.mqtt.isConnected && this.topicPrefix) {
        const presenceTopic = `${this.topicPrefix}/presence/${this.peerId}`
        void encryptJson({ online: false, peerId: this.peerId, role: this.role }, this.aesKey).then((off) => {
          this.mqtt?.publish(presenceTopic, off, true)
          this.mqtt?.close()
          this.mqtt = null
        })
      } else {
        this.mqtt.close()
        this.mqtt = null
      }
    }
    if (this.ws) {
      this.ws.onclose = null
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
    this.knownPeers.clear()
  }
}
