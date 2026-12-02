export interface Env {
  ROOMS: DurableObjectNamespace
  ASSETS: Fetcher
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const roomMatch = url.pathname.match(/^\/room\/([^/]+)$/)
    if (roomMatch) {
      const room = roomMatch[1]
      const id = env.ROOMS.idFromName(room)
      const stub = env.ROOMS.get(id)
      return stub.fetch(request)
    }
    // static assets
    return env.ASSETS.fetch(request)
  }
}

type Peer = {
  id: string
  role: 'device' | 'viewer'
  ws: WebSocket
}

export class RoomDO {
  private peers = new Map<string, Peer>()
  private state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.state = state
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket', { status: 400 })
    }
    const url = new URL(request.url)
    const peerId = url.searchParams.get('peerId') || crypto.randomUUID()
    const role = (url.searchParams.get('role') as 'device' | 'viewer') || 'viewer'

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)
    this.state.acceptWebSocket(server)
    server.serializeAttachment({ peerId, role })
    this.peers.set(peerId, { id: peerId, role, ws: server })

    // tell existing peers about newcomer
    this.broadcast({ type: 'peer-joined', peerId, role }, peerId)
    // tell newcomer about existing peers
    for (const [id, p] of this.peers) {
      if (id !== peerId) {
        server.send(JSON.stringify({ type: 'peer-joined', peerId: id, role: p.role }))
      }
    }

    return new Response(null, { status: 101, webSocket: client })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string') return
    let msg: any
    try {
      msg = JSON.parse(message)
    } catch {
      return
    }
    const attachment = ws.deserializeAttachment() as { peerId: string; role: string } | null
    const from = attachment?.peerId || msg.from
    msg.from = from

    const to = msg.to as string | undefined
    if (to) {
      const target = this.peers.get(to)
      if (target) {
        try {
          target.ws.send(JSON.stringify(msg))
        } catch {
          this.peers.delete(to)
        }
      }
      return
    }
    // broadcast to room (except sender)
    this.broadcast(msg, from)
  }

  async webSocketClose(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as { peerId: string } | null
    if (attachment?.peerId) {
      this.peers.delete(attachment.peerId)
      this.broadcast({ type: 'peer-left', peerId: attachment.peerId }, attachment.peerId)
    }
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws)
  }

  private broadcast(msg: any, except?: string) {
    const data = JSON.stringify(msg)
    for (const [id, p] of this.peers) {
      if (id === except) continue
      try {
        p.ws.send(data)
      } catch {
        this.peers.delete(id)
      }
    }
  }
}
