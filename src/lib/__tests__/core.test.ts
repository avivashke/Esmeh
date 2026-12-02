import { describe, expect, it } from 'vitest'
import {
  buildConnectPacket,
  buildPublishPacket,
  buildSubscribePacket,
  decodeRemainingLength,
  encodeRemainingLength,
  parseMqttPackets
} from '../mqttWs'
import { decryptJson, deriveRoomSecret, encryptJson } from '../crypto'
import { computeFrameMetrics, DistressClassifier } from '../audioAnalysis'

describe('MQTT 3.1.1 packet codec', () => {
  it('encodes and decodes remaining lengths across single and multi-byte boundaries', () => {
    for (const n of [0, 1, 127, 128, 255, 16383, 16384, 65535]) {
      const encoded = new Uint8Array(encodeRemainingLength(n))
      const decoded = decodeRemainingLength(encoded, 0)
      expect(decoded?.value).toBe(n)
      expect(decoded?.bytesRead).toBe(encoded.length)
    }
  })

  it('round-trips PUBLISH packets including UTF-8 Hebrew payloads and fragmented chunks', () => {
    const topic = 'esmeh/v2/abc123/signal'
    const payload = JSON.stringify({ type: 'alert', message: 'נביחה בבית 🐾', big: 'x'.repeat(300) })
    const pkt1 = buildPublishPacket(topic, payload, true)
    const pkt2 = buildPublishPacket('esmeh/v2/abc123/presence/dev1', '{"online":true}', false)

    // Combine and slice mid-packet to test stream reassembly
    const combined = new Uint8Array(pkt1.length + pkt2.length)
    combined.set(pkt1, 0)
    combined.set(pkt2, pkt1.length)

    const partA = combined.subarray(0, pkt1.length + 5)
    const partB = combined.subarray(pkt1.length + 5)

    const first = parseMqttPackets(partA)
    expect(first.packets).toHaveLength(1)
    expect(first.packets[0]).toEqual({
      type: 'publish',
      topic,
      payload,
      retain: true
    })
    expect(first.remaining.length).toBe(5)

    const glued = new Uint8Array(first.remaining.length + partB.length)
    glued.set(first.remaining, 0)
    glued.set(partB, first.remaining.length)

    const second = parseMqttPackets(glued)
    expect(second.packets).toHaveLength(1)
    expect(second.packets[0]).toEqual({
      type: 'publish',
      topic: 'esmeh/v2/abc123/presence/dev1',
      payload: '{"online":true}',
      retain: false
    })
    expect(second.remaining.length).toBe(0)
  })

  it('builds valid CONNECT (with LWT) and SUBSCRIBE packets', () => {
    const conn = buildConnectPacket('esmeh_test', 25, {
      topic: 'esmeh/v2/x/presence/1',
      payload: '{"online":false}',
      retain: true
    })
    expect(conn[0]).toBe(0x10)
    const sub = buildSubscribePacket(7, ['esmeh/v2/x/signal', 'esmeh/v2/x/presence/+'])
    expect(sub[0]).toBe(0x82)
  })
})

describe('End-to-end room payload encryption', () => {
  it('encrypts and decrypts with matching room+pin and rejects wrong pin', async () => {
    const secretA = await deriveRoomSecret('ESMEH-9999', '1234')
    const secretSame = await deriveRoomSecret('esmeh-9999', '1234')
    const secretWrong = await deriveRoomSecret('ESMEH-9999', '0000')

    expect(secretA.topicHash).toBe(secretSame.topicHash)
    expect(secretA.topicHash).not.toBe(secretWrong.topicHash)

    const encrypted = await encryptJson({ type: 'offer', sdp: 'v=0...' }, secretA.key)
    expect(encrypted.startsWith('enc1:')).toBe(true)

    const ok = await decryptJson<{ type: string; sdp: string }>(encrypted, secretSame.key)
    expect(ok).toEqual({ type: 'offer', sdp: 'v=0...' })

    const rejected = await decryptJson(encrypted, secretWrong.key)
    expect(rejected).toBeNull()
  })
})

describe('Smart Dog Distress Classifier', () => {
  it('detects repeated barking bursts while ignoring a single isolated door slam', () => {
    const classifier = new DistressClassifier('medium')
    const quiet = { rms: 0.02, barkBandRatio: 0.2, whineBandRatio: 0.1, howlBandRatio: 0.1, whineTonality: 1, howlTonality: 1 }
    const barkPeak = { rms: 0.28, barkBandRatio: 0.65, whineBandRatio: 0.2, howlBandRatio: 0.2, whineTonality: 1.5, howlTonality: 1.4 }

    // Single isolated slam -> should NOT fire alert
    expect(classifier.process(barkPeak, 1000)).toBeNull()
    expect(classifier.process(quiet, 1200)).toBeNull()

    // Second bark within 5s -> SHOULD fire bark alert!
    const alert = classifier.process(barkPeak, 2000)
    expect(alert).not.toBeNull()
    expect(alert?.kind).toBe('bark')
  })

  it('detects sustained tonal dog whining while ignoring broadband AC/fan noise', () => {
    const classifier = new DistressClassifier('medium')

    // Broadband AC noise (low tonality ~1.2, moderate rms)
    const acNoise = { rms: 0.06, barkBandRatio: 0.3, whineBandRatio: 0.4, howlBandRatio: 0.2, whineTonality: 1.2, howlTonality: 1.1 }
    for (let i = 0; i < 30; i++) {
      expect(classifier.process(acNoise, 1000 + i * 100)).toBeNull()
    }

    // Sustained tonal whine (high tonality > 3 in 900-4500Hz)
    const whine = { rms: 0.16, barkBandRatio: 0.3, whineBandRatio: 0.55, howlBandRatio: 0.15, whineTonality: 4.5, howlTonality: 1.2 }
    let triggered = null
    for (let i = 0; i < 15; i++) {
      const res = classifier.process(whine, 5000 + i * 100)
      if (res) {
        triggered = res
        break
      }
    }
    expect(triggered).not.toBeNull()
    expect(triggered?.kind).toBe('whine')
  })

  it('suppresses alerts completely while owner is talking via Talk-Back', () => {
    const classifier = new DistressClassifier('high')
    const loud = { rms: 0.4, barkBandRatio: 0.7, whineBandRatio: 0.5, howlBandRatio: 0.4, whineTonality: 4.0, howlTonality: 3.5 }

    classifier.suppressFor(3000, 10000)
    for (let i = 0; i < 20; i++) {
      expect(classifier.process(loud, 10000 + i * 100)).toBeNull()
    }
  })

  it('computes accurate Hz-band metrics from FFT bins', () => {
    const fftSize = 2048
    const sampleRate = 48000
    const time = new Uint8Array(fftSize).fill(128)
    for (let i = 0; i < fftSize; i++) {
      time[i] = Math.round(128 + 40 * Math.sin((2 * Math.PI * 2000 * i) / sampleRate))
    }
    const freq = new Uint8Array(fftSize / 2).fill(2)
    // Put strong tonal peak at ~2000 Hz (bin ~85)
    const bin2k = Math.round(2000 / (sampleRate / fftSize))
    freq[bin2k] = 240
    freq[bin2k + 1] = 180

    const metrics = computeFrameMetrics(time, freq, sampleRate, fftSize)
    expect(metrics.rms).toBeGreaterThan(0.15)
    expect(metrics.whineTonality).toBeGreaterThan(5)
  })
})
