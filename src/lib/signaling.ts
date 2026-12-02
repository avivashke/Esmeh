export type SignalMsg =
  | { type: 'peer-joined'; peerId: string; role: 'device' | 'viewer' }
  | { type: 'peer-left'; peerId: string }
  | { type: 'offer'; from: string; sdp: RTCSessionDescriptionInit }
  | { type: 'answer'; from: string; sdp: RTCSessionDescriptionInit }
  | { type: 'ice'; from: string; candidate: RTCIceCandidateInit }
  | { type: 'alert'; from: string; kind: string; message: string }
  | { type: 'ready' }

export type SignalHandler = (msg: SignalMsg) => void

export class SignalingClient {
  private ws: WebSocket | null = null
  private handlers = new Set<SignalHandler>()
  private room: string
  private role: 'device' | 'viewer'
  private peerId: string
  private url: string
  private reconnectTimer: number | null = null

  constructor(opts: { url: string; room: string; role: 'device' | 'viewer' }) {
    this.url = opts.url.replace(/\/$/, '')
    this.room = opts.room
    this.role = opts.role
    this.peerId = `${opts.role}-${Math.random().toString(36).slice(2, 10)}`
  }

  get id() {
    return this.peerId
  }

  on(handler: SignalHandler) {
    this.handlers.add(handler)
    return () => this.handlers.delete(handler)
  }

  private emit(msg: SignalMsg) {
    for (const h of this.handlers) h(msg)
  }

  connect() {
    let base = this.url
    if (!base) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      base = `${proto}//${window.location.host}`
    } else {
      base = base.replace(/^http/, 'ws')
    }
    const wsUrl = `${base}/room/${encodeURIComponent(this.room)}?role=${this.role}&peerId=${this.peerId}`
    this.ws = new WebSocket(wsUrl)
    this.ws.onopen = () => this.emit({ type: 'ready' })
    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as SignalMsg
        this.emit(msg)
      } catch {
        /* ignore */
      }
    }
    this.ws.onclose = () => {
      this.reconnectTimer = window.setTimeout(() => this.connect(), 2000)
    }
    this.ws.onerror = () => {
      try {
        this.ws?.close()
      } catch {
        /* ignore */
      }
    }
  }

  send(msg: any) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify({ ...msg, from: this.peerId }))
  }

  close() {
    if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer)
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }
}
