export interface Env {
  ROOMS: DurableObjectNamespace
  ASSETS: Fetcher
  CF_TURN_KEY_ID?: string
  CF_TURN_API_TOKEN?: string
  METERED_APP_NAME?: string
  METERED_API_KEY?: string
}

const DEFAULT_STUN: RTCIceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
]

interface RTCIceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

type StoredAlert = {
  id: number
  kind: string
  message: string
  level?: number
  timestamp: number
  snapshot?: string
}

type PeerAttachment = {
  peerId: string
  role: 'device' | 'viewer'
  joinedAt: number
}

const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin'
}

const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "connect-src 'self' https://ntfy.sh wss: https:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  'upgrade-insecure-requests'
].join('; ')

const ALERT_TTL_MS = 24 * 60 * 60 * 1000
const MAX_ROOM_PEERS = 8
const MAX_WS_MSG_BYTES = 64 * 1024
const JPEG_DATA_URI_RE = /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/
const VALID_NTFY_TOPIC_RE = /^esmeh-[a-zA-Z0-9_-]{8,64}$/

const rateBuckets = new Map<string, { count: number; resetAt: number }>()
function checkRateLimit(request: Request, bucket: string, maxReq = 30, windowMs = 60_000): boolean {
  const ip = request.headers.get('CF-Connecting-IP') || 'local'
  const key = `${bucket}:${ip}`
  const now = Date.now()
  if (rateBuckets.size > 500) {
    for (const [k, v] of rateBuckets.entries()) {
      if (v.resetAt <= now) rateBuckets.delete(k)
    }
  }
  const entry = rateBuckets.get(key)
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs })
    return true
  }
  entry.count += 1
  return entry.count <= maxReq
}

function isSameOriginOrDirect(request: Request): boolean {
  const origin = request.headers.get('Origin')
  const reqOrigin = new URL(request.url).origin
  if (origin && origin !== reqOrigin) {
    // Allow local dev previews only from localhost/127.0.0.1
    try {
      const o = new URL(origin)
      const r = new URL(reqOrigin)
      const bothLocal = ['localhost', '127.0.0.1'].includes(o.hostname) && ['localhost', '127.0.0.1'].includes(r.hostname)
      if (!bothLocal) return false
    } catch {
      return false
    }
  }
  const secFetchSite = request.headers.get('Sec-Fetch-Site')
  if (secFetchSite === 'cross-site') return false
  return true
}

function withSecurityHeaders(res: Response): Response {
  const headers = new Headers(res.headers)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v)
  }
  const ct = headers.get('Content-Type') || ''
  if (ct.includes('text/html') && !headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', PAGE_CSP)
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      ...SECURITY_HEADERS
    }
  })
}

async function handleIce(request: Request, env: Env): Promise<Response> {
  if (!isSameOriginOrDirect(request)) {
    return json({ error: 'Forbidden origin' }, 403)
  }
  if (!checkRateLimit(request, 'ice', 15, 60_000)) {
    return json({ error: 'Rate limit exceeded' }, 429)
  }

  const iceServers: RTCIceServer[] = [...DEFAULT_STUN]
  let hasTurn = false

  if (env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CF_TURN_KEY_ID)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.CF_TURN_API_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ ttl: 3600 })
        }
      )
      if (res.ok) {
        const body = (await res.json()) as { iceServers?: RTCIceServer | RTCIceServer[] }
        const list = Array.isArray(body.iceServers)
          ? body.iceServers
          : body.iceServers
            ? [body.iceServers]
            : []
        if (list.length > 0) {
          const cleaned = list.map((s) => ({
            ...s,
            urls: Array.isArray(s.urls) ? s.urls.filter((u) => !u.includes(':53')) : s.urls
          }))
          iceServers.unshift(...cleaned)
          hasTurn = true
        }
      }
    } catch {
      // fall through to STUN
    }
  } else if (env.METERED_APP_NAME && env.METERED_API_KEY) {
    try {
      const res = await fetch(
        `https://${encodeURIComponent(env.METERED_APP_NAME)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`
      )
      if (res.ok) {
        const list = (await res.json()) as RTCIceServer[]
        if (Array.isArray(list) && list.length > 0) {
          iceServers.unshift(...list)
          hasTurn = true
        }
      }
    } catch {
      // fall through to STUN
    }
  }

  return json({ iceServers, hasTurn })
}

async function handleNotify(request: Request): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  if (!isSameOriginOrDirect(request)) return json({ error: 'Forbidden origin' }, 403)
  if (!checkRateLimit(request, 'notify', 12, 60_000)) {
    return json({ error: 'Rate limit exceeded' }, 429)
  }
  try {
    const body = (await request.json()) as {
      ntfyTopic?: string
      title?: string
      message?: string
      priority?: string
      tags?: string
    }
    const topic = (body.ntfyTopic || '').trim()
    if (!VALID_NTFY_TOPIC_RE.test(topic)) {
      return json({ error: 'Invalid ntfy topic (must start with esmeh- and be at least 14 chars)' }, 400)
    }

    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: (body.title || 'Esmeh Alert').slice(0, 120),
        Priority: ['min', 'low', 'default', 'high', 'urgent'].includes(body.priority || '') ? (body.priority as string) : 'high',
        Tags: String(body.tags || 'dog,warning').slice(0, 64)
      },
      body: (body.message || 'זוהתה פעילות אצל הכלבה').slice(0, 500)
    })
    return json({ ok: res.ok, status: res.status })
  } catch {
    return json({ ok: false, error: 'Notification relay failed' }, 500)
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)

    if (url.pathname === '/api/health') {
      return json({
        ok: true,
        backend: 'cloudflare-do',
        hasTurn: Boolean((env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) || (env.METERED_APP_NAME && env.METERED_API_KEY))
      })
    }

    if (url.pathname === '/api/ice') {
      return handleIce(request, env)
    }

    if (url.pathname === '/api/notify') {
      return handleNotify(request)
    }

    const roomMatch = url.pathname.match(/^\/room\/([^/]+)$/)
    if (roomMatch) {
      if (!isSameOriginOrDirect(request)) {
        return json({ error: 'Cross-site WebSocket forbidden' }, 403)
      }
      const room = decodeURIComponent(roomMatch[1])
      if (room.length < 6 || room.length > 128) {
        return json({ error: 'Invalid room identifier' }, 400)
      }
      const id = env.ROOMS.idFromName(room)
      const stub = env.ROOMS.get(id)
      return stub.fetch(request)
    }

    const assetRes = await env.ASSETS.fetch(request)
    return withSecurityHeaders(assetRes)
  }
}

export class RoomDO {
  private state: DurableObjectState
  private msgWindow = new Map<string, { count: number; resetAt: number }>()

  constructor(state: DurableObjectState) {
    this.state = state
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }

  private getPeers(): Array<{ ws: WebSocket; meta: PeerAttachment }> {
    const sockets = this.state.getWebSockets()
    const result: Array<{ ws: WebSocket; meta: PeerAttachment }> = []
    for (const ws of sockets) {
      try {
        const meta = ws.deserializeAttachment() as PeerAttachment | null
        if (meta?.peerId) {
          result.push({ ws, meta })
        }
      } catch {
        // ignore detached socket
      }
    }
    return result
  }

  private async getFreshAlerts(): Promise<StoredAlert[]> {
    const now = Date.now()
    const history = (await this.state.storage.get<StoredAlert[]>('alerts')) || []
    const fresh = history.filter((a) => now - (a.timestamp || 0) <= ALERT_TTL_MS)
    if (fresh.length !== history.length) {
      await this.state.storage.put('alerts', fresh)
    }
    return fresh
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket', { status: 400 })
    }

    const peers = this.getPeers()
    if (peers.length >= MAX_ROOM_PEERS) {
      return new Response('Room peer limit reached', { status: 429 })
    }

    const url = new URL(request.url)
    const rawPeerId = (url.searchParams.get('peerId') || '').trim()
    const peerId = /^[a-zA-Z0-9_-]{8,64}$/.test(rawPeerId) ? rawPeerId : crypto.randomUUID()
    const role: 'device' | 'viewer' = url.searchParams.get('role') === 'device' ? 'device' : 'viewer'

    // Reject duplicate active peerId replacement if already connected recently (<10s) to block takeover
    for (const { ws, meta } of peers) {
      if (meta.peerId === peerId) {
        if (Date.now() - meta.joinedAt < 10_000) {
          return new Response('Peer ID conflict', { status: 409 })
        }
        try {
          ws.close(1000, 'replaced')
        } catch {
          // ignore
        }
      }
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server)
    server.serializeAttachment({ peerId, role, joinedAt: Date.now() } satisfies PeerAttachment)

    this.broadcast({ type: 'peer-joined', peerId, role }, peerId)

    for (const { meta } of this.getPeers()) {
      if (meta.peerId !== peerId) {
        try {
          server.send(JSON.stringify({ type: 'peer-joined', peerId: meta.peerId, role: meta.role }))
        } catch {
          // ignore
        }
      }
    }

    try {
      const history = await this.getFreshAlerts()
      if (history.length > 0) {
        server.send(JSON.stringify({ type: 'alert-history', alerts: history }))
      }
    } catch {
      // ignore storage read failure
    }

    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return
    if (message.length > MAX_WS_MSG_BYTES) return
    if (message === 'ping') {
      try {
        ws.send('pong')
      } catch {
        // ignore
      }
      return
    }

    const attachment = ws.deserializeAttachment() as PeerAttachment | null
    if (!attachment?.peerId) return

    const now = Date.now()
    const win = this.msgWindow.get(attachment.peerId)
    if (!win || win.resetAt <= now) {
      this.msgWindow.set(attachment.peerId, { count: 1, resetAt: now + 60_000 })
    } else {
      win.count += 1
      if (win.count > 240) return
    }

    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(message) as Record<string, unknown>
    } catch {
      return
    }

    const from = attachment.peerId
    msg.from = from
    msg.role = attachment.role

    // Enforce role authorization on sensitive events
    if ((msg.type === 'alert' || msg.type === 'telemetry') && attachment.role !== 'device') return
    if (msg.type === 'cmd' && attachment.role !== 'viewer') return

    // Persist distress alerts in DO storage (capped at 50, 24h TTL, strict JPEG data-URI check)
    if (msg.type === 'alert') {
      const validSnap =
        typeof msg.snapshot === 'string' &&
        msg.snapshot.length < 48_000 &&
        JPEG_DATA_URI_RE.test(msg.snapshot)
          ? msg.snapshot
          : undefined
      msg.snapshot = validSnap
      try {
        const entry: StoredAlert = {
          id: typeof msg.id === 'number' ? msg.id : Date.now(),
          kind: String(msg.kind || 'loud').slice(0, 24),
          message: String(msg.message || '').slice(0, 200),
          level: typeof msg.level === 'number' ? msg.level : undefined,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
          snapshot: validSnap
        }
        const existing = await this.getFreshAlerts()
        const updated = [entry, ...existing].slice(0, 50)
        await this.state.storage.put('alerts', updated)
      } catch {
        // ignore storage error
      }
    }

    if (msg.type === 'clear-alerts') {
      try {
        await this.state.storage.put('alerts', [])
      } catch {
        // ignore
      }
    }

    const to = typeof msg.to === 'string' ? msg.to : undefined
    if (to) {
      for (const { ws: targetWs, meta } of this.getPeers()) {
        if (meta.peerId === to) {
          try {
            targetWs.send(JSON.stringify(msg))
          } catch {
            try {
              targetWs.close(1011, 'send failed')
            } catch {
              // ignore
            }
          }
          break
        }
      }
      return
    }

    this.broadcast(msg, from)
  }

  async webSocketClose(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as PeerAttachment | null
    if (attachment?.peerId) {
      this.msgWindow.delete(attachment.peerId)
      this.broadcast({ type: 'peer-left', peerId: attachment.peerId, role: attachment.role }, attachment.peerId)
    }
  }

  private broadcast(payload: unknown, exceptPeerId?: string) {
    const encoded = JSON.stringify(payload)
    for (const { ws, meta } of this.getPeers()) {
      if (exceptPeerId && meta.peerId === exceptPeerId) continue
      try {
        ws.send(encoded)
      } catch {
        try {
          ws.close(1011, 'broadcast failed')
        } catch {
          // ignore
        }
      }
    }
  }
}
