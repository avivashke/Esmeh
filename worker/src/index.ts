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

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  })
}

async function handleIce(env: Env): Promise<Response> {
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
          body: JSON.stringify({ ttl: 86400 })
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
          // Filter out UDP port 53 which is frequently blocked by ISPs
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
  try {
    const body = (await request.json()) as {
      ntfyTopic?: string
      title?: string
      message?: string
      priority?: string
      tags?: string
    }
    const topic = (body.ntfyTopic || '').trim().replace(/[^a-zA-Z0-9_-]/g, '')
    if (!topic) return json({ error: 'Invalid ntfy topic' }, 400)

    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: (body.title || 'Esmeh Alert').slice(0, 120),
        Priority: body.priority || 'high',
        Tags: body.tags || 'dog,warning'
      },
      body: (body.message || 'זוהתה פעילות אצל הכלבה').slice(0, 500)
    })
    return json({ ok: res.ok, status: res.status })
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500)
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
      return handleIce(env)
    }

    if (url.pathname === '/api/notify') {
      return handleNotify(request)
    }

    const roomMatch = url.pathname.match(/^\/room\/([^/]+)$/)
    if (roomMatch) {
      const room = decodeURIComponent(roomMatch[1])
      const id = env.ROOMS.idFromName(room)
      const stub = env.ROOMS.get(id)
      return stub.fetch(request)
    }

    return env.ASSETS.fetch(request)
  }
}

export class RoomDO {
  private state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.state = state
    // Zero-cost hibernation-compatible ping/pong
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

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket', { status: 400 })
    }

    const url = new URL(request.url)
    const peerId = url.searchParams.get('peerId') || crypto.randomUUID()
    const role: 'device' | 'viewer' = url.searchParams.get('role') === 'device' ? 'device' : 'viewer'

    // Close any stale socket with the same peerId before accepting new one
    for (const { ws, meta } of this.getPeers()) {
      if (meta.peerId === peerId) {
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

    // Notify existing peers about newcomer
    this.broadcast({ type: 'peer-joined', peerId, role }, peerId)

    // Notify newcomer about all currently connected peers (survives hibernation!)
    for (const { meta } of this.getPeers()) {
      if (meta.peerId !== peerId) {
        try {
          server.send(JSON.stringify({ type: 'peer-joined', peerId: meta.peerId, role: meta.role }))
        } catch {
          // ignore
        }
      }
    }

    // Send persisted recent alert history to newly connected peer
    try {
      const history = (await this.state.storage.get<StoredAlert[]>('alerts')) || []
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
    if (message === 'ping') {
      try {
        ws.send('pong')
      } catch {
        // ignore
      }
      return
    }

    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(message) as Record<string, unknown>
    } catch {
      return
    }

    const attachment = ws.deserializeAttachment() as PeerAttachment | null
    const from = attachment?.peerId || (typeof msg.from === 'string' ? msg.from : '')
    msg.from = from
    if (attachment?.role) msg.role = attachment.role

    // Persist distress alerts in DO storage (capped at 50, strip huge snapshots > 45KB)
    if (msg.type === 'alert') {
      try {
        const snapshot = typeof msg.snapshot === 'string' && msg.snapshot.length < 48000 ? msg.snapshot : undefined
        const entry: StoredAlert = {
          id: typeof msg.id === 'number' ? msg.id : Date.now(),
          kind: String(msg.kind || 'loud'),
          message: String(msg.message || ''),
          level: typeof msg.level === 'number' ? msg.level : undefined,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Date.now(),
          snapshot
        }
        const existing = (await this.state.storage.get<StoredAlert[]>('alerts')) || []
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
      this.broadcast({ type: 'peer-left', peerId: attachment.peerId, role: attachment.role }, attachment.peerId)
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws)
  }

  private broadcast(msg: unknown, exceptPeerId?: string) {
    const data = JSON.stringify(msg)
    for (const { ws, meta } of this.getPeers()) {
      if (meta.peerId === exceptPeerId) continue
      try {
        ws.send(data)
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
