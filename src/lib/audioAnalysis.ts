import type { SensitivityLevel } from './storage'

export type DistressKind = 'bark' | 'whine' | 'howl' | 'loud'

export interface DistressEvent {
  kind: DistressKind
  level: number // 0..100
  labelHe: string
  descriptionHe: string
}

export interface FrameMetrics {
  rms: number
  barkBandRatio: number // 300 - 2500 Hz
  whineBandRatio: number // 900 - 4500 Hz
  howlBandRatio: number // 280 - 1400 Hz
  whineTonality: number // peak / mean ratio in whine band
  howlTonality: number // peak / mean ratio in howl band
}

export const DISTRESS_META: Record<DistressKind, { labelHe: string; descriptionHe: string }> = {
  bark: {
    labelHe: 'נביחות חוזרות',
    descriptionHe: 'זוהו נביחות חוזרות של הכלבה'
  },
  whine: {
    labelHe: 'יללה / בכי',
    descriptionHe: 'זוהתה יללה או צליל מצוקה גבוה'
  },
  howl: {
    labelHe: 'יבבה ממושכת',
    descriptionHe: 'זוהתה יבבה או קריאה ממושכת'
  },
  loud: {
    labelHe: 'רעש חריג בבית',
    descriptionHe: 'זוהה רעש חזק וממושך בחדר'
  }
}

interface SensitivityProfile {
  minRms: number
  snrRatio: number // how many times louder than ambient noise floor
  barkBurstsNeeded: number
  whineTicksNeeded: number // each tick is 100ms
  howlTicksNeeded: number
  loudTicksNeeded: number
  cooldownMs: number
}

const PROFILES: Record<Exclude<SensitivityLevel, 'off'>, SensitivityProfile> = {
  low: {
    minRms: 0.14,
    snrRatio: 3.2,
    barkBurstsNeeded: 3,
    whineTicksNeeded: 15,
    howlTicksNeeded: 20,
    loudTicksNeeded: 18,
    cooldownMs: 18000
  },
  medium: {
    minRms: 0.085,
    snrRatio: 2.5,
    barkBurstsNeeded: 2,
    whineTicksNeeded: 11,
    howlTicksNeeded: 15,
    loudTicksNeeded: 14,
    cooldownMs: 12000
  },
  high: {
    minRms: 0.05,
    snrRatio: 2.0,
    barkBurstsNeeded: 2,
    whineTicksNeeded: 8,
    howlTicksNeeded: 11,
    loudTicksNeeded: 10,
    cooldownMs: 9000
  }
}

/**
 * Pure spectral feature extraction from time-domain & FFT frequency-domain arrays.
 * Exported for unit testing.
 */
export function computeFrameMetrics(
  timeDomain: Uint8Array,
  freqData: Uint8Array,
  sampleRate: number,
  fftSize: number
): FrameMetrics {
  let sumSq = 0
  for (let i = 0; i < timeDomain.length; i++) {
    const v = (timeDomain[i] - 128) / 128
    sumSq += v * v
  }
  const rms = Math.sqrt(sumSq / Math.max(1, timeDomain.length))

  const hzPerBin = sampleRate / fftSize
  const binOf = (hz: number) => Math.max(1, Math.min(freqData.length - 1, Math.round(hz / hzPerBin)))

  let totalEnergy = 0
  for (let i = 1; i < freqData.length; i++) totalEnergy += freqData[i]

  const bandStats = (lowHz: number, highHz: number) => {
    const lo = binOf(lowHz)
    const hi = Math.max(lo + 1, binOf(highHz))
    let sum = 0
    let peak = 0
    let count = 0
    for (let i = lo; i <= hi && i < freqData.length; i++) {
      const val = freqData[i]
      sum += val
      if (val > peak) peak = val
      count++
    }
    const mean = count > 0 ? sum / count : 0
    const ratio = totalEnergy > 0 ? sum / totalEnergy : 0
    const tonality = mean > 2 ? peak / mean : 0
    return { ratio, tonality }
  }

  const bark = bandStats(300, 2500)
  const whine = bandStats(900, 4500)
  const howl = bandStats(280, 1400)

  return {
    rms,
    barkBandRatio: bark.ratio,
    whineBandRatio: whine.ratio,
    howlBandRatio: howl.ratio,
    whineTonality: whine.tonality,
    howlTonality: howl.tonality
  }
}

/**
 * Stateful distress classifier (pure logic, decoupled from Web Audio API for deterministic testing).
 */
export class DistressClassifier {
  private sensitivity: SensitivityLevel
  private noiseFloor = 0.02
  private whineTicks = 0
  private howlTicks = 0
  private loudTicks = 0
  private inBarkBurst = false
  private barkTimestamps: number[] = []
  private lastAlertAt = 0
  private suppressedUntil = 0

  constructor(sensitivity: SensitivityLevel = 'medium') {
    this.sensitivity = sensitivity
  }

  setSensitivity(level: SensitivityLevel) {
    this.sensitivity = level
    this.resetCounters()
  }

  suppressFor(ms: number, now = Date.now()) {
    this.suppressedUntil = Math.max(this.suppressedUntil, now + ms)
    this.resetCounters()
  }

  private resetCounters() {
    this.whineTicks = 0
    this.howlTicks = 0
    this.loudTicks = 0
    this.inBarkBurst = false
    this.barkTimestamps = []
  }

  process(metrics: FrameMetrics, now = Date.now()): DistressEvent | null {
    if (this.sensitivity === 'off') return null

    if (now < this.suppressedUntil) {
      return null
    }

    const profile = PROFILES[this.sensitivity]
    const threshold = Math.max(profile.minRms, this.noiseFloor * profile.snrRatio)
    const isActive = metrics.rms > threshold

    // Update ambient noise floor slowly when quiet (adaptive room calibration)
    if (!isActive) {
      this.noiseFloor = this.noiseFloor * 0.97 + metrics.rms * 0.03
      this.noiseFloor = Math.max(0.008, Math.min(0.12, this.noiseFloor))
    }

    // 1. Bark detection: sharp impulsive bursts in 300-2500Hz
    const isBarkPeak =
      metrics.rms > threshold * 1.25 &&
      metrics.barkBandRatio > 0.42

    if (isBarkPeak && !this.inBarkBurst) {
      this.inBarkBurst = true
      this.barkTimestamps.push(now)
    } else if (metrics.rms < threshold * 0.85) {
      this.inBarkBurst = false
    }
    // Keep bursts from the last 5 seconds
    this.barkTimestamps = this.barkTimestamps.filter((ts) => now - ts <= 5000)

    // 2. Whine detection: sustained tonal energy in 900-4500Hz (distinguishes crying from AC/fan)
    const isWhineFrame =
      isActive &&
      metrics.whineBandRatio > 0.35 &&
      metrics.whineTonality >= 2.6

    this.whineTicks = isWhineFrame ? this.whineTicks + 1 : Math.max(0, this.whineTicks - 2)

    // 3. Howl detection: sustained tonal energy in 280-1400Hz
    const isHowlFrame =
      isActive &&
      metrics.howlBandRatio > 0.38 &&
      metrics.howlTonality >= 2.8

    this.howlTicks = isHowlFrame ? this.howlTicks + 1 : Math.max(0, this.howlTicks - 2)

    // 4. General sustained loud distress
    this.loudTicks = isActive ? this.loudTicks + 1 : Math.max(0, this.loudTicks - 1)

    if (this.lastAlertAt > 0 && now - this.lastAlertAt < profile.cooldownMs) {
      return null
    }

    const level = Math.min(100, Math.round(metrics.rms * 250))

    let kind: DistressKind | null = null
    if (this.whineTicks >= profile.whineTicksNeeded) {
      kind = 'whine'
    } else if (this.howlTicks >= profile.howlTicksNeeded) {
      kind = 'howl'
    } else if (this.barkTimestamps.length >= profile.barkBurstsNeeded) {
      kind = 'bark'
    } else if (this.loudTicks >= profile.loudTicksNeeded) {
      kind = 'loud'
    }

    if (!kind) return null

    this.lastAlertAt = now
    this.resetCounters()
    const meta = DISTRESS_META[kind]
    return {
      kind,
      level,
      labelHe: meta.labelHe,
      descriptionHe: meta.descriptionHe
    }
  }
}

export class DistressDetector {
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private timeData: Uint8Array<ArrayBuffer> | null = null
  private freqData: Uint8Array<ArrayBuffer> | null = null
  private timer: number | null = null
  private classifier: DistressClassifier
  private onEvent: (e: DistressEvent) => void
  private onLevel?: (level: number) => void
  private talkingActive = false

  constructor(opts: {
    sensitivity?: SensitivityLevel
    onEvent: (e: DistressEvent) => void
    onLevel?: (level: number) => void
  }) {
    this.classifier = new DistressClassifier(opts.sensitivity || 'medium')
    this.onEvent = opts.onEvent
    this.onLevel = opts.onLevel
  }

  setSensitivity(level: SensitivityLevel) {
    this.classifier.setSensitivity(level)
  }

  /**
   * Suppresses detection while the owner is speaking through the tablet speakers,
   * plus a 2-second grace window afterward so echo doesn't trigger false alerts.
   */
  setOwnerTalking(active: boolean) {
    this.talkingActive = active
    if (!active) {
      this.classifier.suppressFor(2000)
    }
  }

  attach(stream: MediaStream) {
    this.stop()
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    this.ctx = new AudioCtx()
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {})
    }

    const src = this.ctx.createMediaStreamSource(stream)
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 2048
    this.analyser.smoothingTimeConstant = 0.4
    src.connect(this.analyser)

    this.timeData = new Uint8Array(this.analyser.fftSize)
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount)

    // Use setInterval (100ms) instead of requestAnimationFrame so it keeps running on dimmed Android screens!
    this.timer = window.setInterval(() => this.tick(), 100)
  }

  private tick() {
    if (!this.analyser || !this.timeData || !this.freqData || !this.ctx) return
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {})
    }

    this.analyser.getByteTimeDomainData(this.timeData)
    this.analyser.getByteFrequencyData(this.freqData)

    const metrics = computeFrameMetrics(this.timeData, this.freqData, this.ctx.sampleRate, this.analyser.fftSize)
    const displayLevel = Math.min(100, Math.round(metrics.rms * 280))
    this.onLevel?.(displayLevel)

    if (this.talkingActive) {
      this.classifier.suppressFor(500)
      return
    }

    const evt = this.classifier.process(metrics)
    if (evt) {
      this.onEvent(evt)
    }
  }

  stop() {
    if (this.timer !== null) {
      window.clearInterval(this.timer)
      this.timer = null
    }
    try {
      this.ctx?.close()
    } catch {
      // ignore
    }
    this.ctx = null
    this.analyser = null
    this.timeData = null
    this.freqData = null
  }
}
