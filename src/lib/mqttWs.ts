/**
 * Lightweight, zero-dependency MQTT 3.1.1 over WebSocket (WSS) client.
 * Used as a zero-config fallback signaling transport when deployed to
 * pure static Cloudflare Pages without a Durable Object binding.
 */

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export function encodeRemainingLength(length: number): number[] {
  const out: number[] = []
  let x = length
  do {
    let encodedByte = x % 128
    x = Math.floor(x / 128)
    if (x > 0) encodedByte |= 128
    out.push(encodedByte)
  } while (x > 0)
  return out
}

export function decodeRemainingLength(buf: Uint8Array, offset: number): { value: number; bytesRead: number } | null {
  let multiplier = 1
  let value = 0
  let bytesRead = 0
  let encodedByte = 0
  do {
    if (offset + bytesRead >= buf.length) return null
    encodedByte = buf[offset + bytesRead]
    value += (encodedByte & 127) * multiplier
    multiplier *= 128
    bytesRead++
    if (bytesRead > 4) return null
  } while ((encodedByte & 128) !== 0)
  return { value, bytesRead }
}

function encodeUtf8String(str: string): Uint8Array {
  const bytes = textEncoder.encode(str)
  const out = new Uint8Array(2 + bytes.length)
  out[0] = (bytes.length >> 8) & 0xff
  out[1] = bytes.length & 0xff
  out.set(bytes, 2)
  return out
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

export interface MqttWill {
  topic: string
  payload: string
  retain?: boolean
}

export function buildConnectPacket(clientId: string, keepAliveSec = 30, will?: MqttWill): Uint8Array {
  const protoName = encodeUtf8String('MQTT')
  const protoLevel = new Uint8Array([0x04]) // MQTT 3.1.1
  let flags = 0x02 // Clean Session
  if (will) {
    flags |= 0x04 // Will Flag
    if (will.retain) flags |= 0x20 // Will Retain
  }
  const connectFlags = new Uint8Array([flags])
  const keepAlive = new Uint8Array([(keepAliveSec >> 8) & 0xff, keepAliveSec & 0xff])

  const payloadParts: Uint8Array[] = [encodeUtf8String(clientId)]
  if (will) {
    payloadParts.push(encodeUtf8String(will.topic))
    payloadParts.push(encodeUtf8String(will.payload))
  }

  const variableAndPayload = concatBytes([protoName, protoLevel, connectFlags, keepAlive, ...payloadParts])
  const remLen = new Uint8Array(encodeRemainingLength(variableAndPayload.length))
  return concatBytes([new Uint8Array([0x10]), remLen, variableAndPayload])
}

export function buildSubscribePacket(packetId: number, topics: string[]): Uint8Array {
  const idBytes = new Uint8Array([(packetId >> 8) & 0xff, packetId & 0xff])
  const topicParts: Uint8Array[] = []
  for (const t of topics) {
    topicParts.push(encodeUtf8String(t))
    topicParts.push(new Uint8Array([0x00])) // QoS 0
  }
  const body = concatBytes([idBytes, ...topicParts])
  const remLen = new Uint8Array(encodeRemainingLength(body.length))
  return concatBytes([new Uint8Array([0x82]), remLen, body])
}

export function buildPublishPacket(topic: string, payload: string, retain = false): Uint8Array {
  const headerByte = 0x30 | (retain ? 0x01 : 0x00)
  const topicBytes = encodeUtf8String(topic)
  const payloadBytes = textEncoder.encode(payload)
  const body = concatBytes([topicBytes, payloadBytes])
  const remLen = new Uint8Array(encodeRemainingLength(body.length))
  return concatBytes([new Uint8Array([headerByte]), remLen, body])
}

export function buildPingReqPacket(): Uint8Array {
  return new Uint8Array([0xc0, 0x00])
}

export function buildDisconnectPacket(): Uint8Array {
  return new Uint8Array([0xe0, 0x00])
}

export type ParsedMqttPacket =
  | { type: 'connack'; returnCode: number }
  | { type: 'publish'; topic: string; payload: string; retain: boolean }
  | { type: 'suback'; packetId: number }
  | { type: 'pingresp' }
  | { type: 'other'; packetType: number }

export function parseMqttPackets(buffer: Uint8Array): { packets: ParsedMqttPacket[]; remaining: Uint8Array } {
  const packets: ParsedMqttPacket[] = []
  let offset = 0

  while (offset < buffer.length) {
    const header = buffer[offset]
    const packetType = header >> 4
    const decodedLen = decodeRemainingLength(buffer, offset + 1)
    if (!decodedLen) break

    const totalLen = 1 + decodedLen.bytesRead + decodedLen.value
    if (offset + totalLen > buffer.length) break

    const bodyStart = offset + 1 + decodedLen.bytesRead
    const bodyEnd = offset + totalLen

    if (packetType === 2 && decodedLen.value >= 2) {
      packets.push({ type: 'connack', returnCode: buffer[bodyStart + 1] })
    } else if (packetType === 3) {
      const qos = (header >> 1) & 0x03
      const retain = Boolean(header & 0x01)
      if (bodyStart + 2 <= bodyEnd) {
        const topicLen = (buffer[bodyStart] << 8) | buffer[bodyStart + 1]
        const topicStart = bodyStart + 2
        const topicEnd = topicStart + topicLen
        if (topicEnd <= bodyEnd) {
          const topic = textDecoder.decode(buffer.subarray(topicStart, topicEnd))
          const payloadStart = topicEnd + (qos > 0 ? 2 : 0)
          const payload = payloadStart <= bodyEnd ? textDecoder.decode(buffer.subarray(payloadStart, bodyEnd)) : ''
          packets.push({ type: 'publish', topic, payload, retain })
        }
      }
    } else if (packetType === 9 && decodedLen.value >= 2) {
      packets.push({ type: 'suback', packetId: (buffer[bodyStart] << 8) | buffer[bodyStart + 1] })
    } else if (packetType === 13) {
      packets.push({ type: 'pingresp' })
    } else {
      packets.push({ type: 'other', packetType })
    }

    offset += totalLen
  }

  return { packets, remaining: buffer.slice(offset) }
}

export const PUBLIC_MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt'
]

export interface MqttWsOptions {
  brokers?: string[]
  clientId: string
  will?: MqttWill
  subscribeTopics: string[]
  onConnect: (brokerUrl: string) => void
  onMessage: (topic: string, payload: string, retain: boolean) => void
  onClose: () => void
}

export class MqttWsClient {
  private ws: WebSocket | null = null
  private opts: MqttWsOptions
  private brokerIndex = 0
  private closed = false
  private connected = false
  private pingTimer: number | null = null
  private connectTimeout: number | null = null
  private reconnectTimer: number | null = null
  private recvBuffer: Uint8Array = new Uint8Array(0)
  private nextPacketId = 1

  constructor(opts: MqttWsOptions) {
    this.opts = opts
  }

  get isConnected() {
    return this.connected && this.ws?.readyState === WebSocket.OPEN
  }

  connect() {
    this.closed = false
    this.openNextBroker()
  }

  private openNextBroker() {
    if (this.closed) return
    const brokers = this.opts.brokers && this.opts.brokers.length > 0 ? this.opts.brokers : PUBLIC_MQTT_BROKERS
    const url = brokers[this.brokerIndex % brokers.length]

    this.cleanupSocket()
    this.recvBuffer = new Uint8Array(0)

    try {
      const ws = new WebSocket(url, 'mqtt')
      ws.binaryType = 'arraybuffer'
      this.ws = ws

      this.connectTimeout = window.setTimeout(() => {
        if (!this.connected) {
          this.brokerIndex++
          try {
            ws.close()
          } catch {
            // ignore
          }
        }
      }, 6000)

      ws.onopen = () => {
        if (this.closed) return
        ws.send(buildConnectPacket(this.opts.clientId, 25, this.opts.will))
      }

      ws.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return
        const chunk = new Uint8Array(ev.data)
        const combined = concatBytes([this.recvBuffer, chunk])
        const { packets, remaining } = parseMqttPackets(combined)
        this.recvBuffer = remaining

        for (const pkt of packets) {
          if (pkt.type === 'connack' && pkt.returnCode === 0) {
            if (this.connectTimeout) {
              window.clearTimeout(this.connectTimeout)
              this.connectTimeout = null
            }
            this.connected = true
            if (this.opts.subscribeTopics.length > 0) {
              ws.send(buildSubscribePacket(this.nextPacketId++, this.opts.subscribeTopics))
            }
            this.startPing()
            this.opts.onConnect(url)
          } else if (pkt.type === 'publish') {
            this.opts.onMessage(pkt.topic, pkt.payload, pkt.retain)
          }
        }
      }

      ws.onclose = () => {
        const wasConnected = this.connected
        this.connected = false
        this.stopTimers()
        if (wasConnected) {
          this.opts.onClose()
        } else {
          this.brokerIndex++
        }
        if (!this.closed) {
          const delay = wasConnected ? 1500 : 1200
          this.reconnectTimer = window.setTimeout(() => this.openNextBroker(), delay)
        }
      }

      ws.onerror = () => {
        try {
          ws.close()
        } catch {
          // ignore
        }
      }
    } catch {
      this.brokerIndex++
      if (!this.closed) {
        this.reconnectTimer = window.setTimeout(() => this.openNextBroker(), 2000)
      }
    }
  }

  publish(topic: string, payload: string, retain = false) {
    if (!this.isConnected || !this.ws) return
    try {
      this.ws.send(buildPublishPacket(topic, payload, retain))
    } catch {
      // ignore
    }
  }

  private startPing() {
    this.stopPing()
    this.pingTimer = window.setInterval(() => {
      if (this.isConnected && this.ws) {
        try {
          this.ws.send(buildPingReqPacket())
        } catch {
          // ignore
        }
      }
    }, 20000)
  }

  private stopPing() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private stopTimers() {
    this.stopPing()
    if (this.connectTimeout !== null) {
      window.clearTimeout(this.connectTimeout)
      this.connectTimeout = null
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }

  private cleanupSocket() {
    this.stopTimers()
    if (this.ws) {
      this.ws.onopen = null
      this.ws.onmessage = null
      this.ws.onclose = null
      this.ws.onerror = null
      try {
        this.ws.close()
      } catch {
        // ignore
      }
      this.ws = null
    }
  }

  close() {
    this.closed = true
    this.connected = false
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(buildDisconnectPacket())
      } catch {
        // ignore
      }
    }
    this.cleanupSocket()
  }
}
