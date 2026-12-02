export type DistressEvent = { kind: 'loud' | 'bark' | 'whine'; level: number }

export class DistressDetector {
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private data: any = null
  private freq: any = null
  private raf = 0
  private loudFrames = 0
  private lastAlert = 0
  private onEvent: (e: DistressEvent) => void

  constructor(onEvent: (e: DistressEvent) => void) {
    this.onEvent = onEvent
  }

  attach(stream: MediaStream) {
    this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const src = this.ctx.createMediaStreamSource(stream)
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 2048
    src.connect(this.analyser)
    this.data = new Uint8Array(this.analyser.fftSize) as any
    this.freq = new Uint8Array(this.analyser.frequencyBinCount) as any
    this.loop()
  }

  private loop = () => {
    if (!this.analyser || !this.data || !this.freq) return
    this.analyser.getByteTimeDomainData(this.data)
    this.analyser.getByteFrequencyData(this.freq)

    // RMS volume 0..1
    let sum = 0
    for (let i = 0; i < this.data.length; i++) {
      const v = (this.data[i] - 128) / 128
      sum += v * v
    }
    const rms = Math.sqrt(sum / this.data.length)

    // high-frequency energy ratio (whine/bark)
    let high = 0
    let total = 0
    for (let i = 0; i < this.freq.length; i++) {
      total += this.freq[i]
      if (i > this.freq.length * 0.35) high += this.freq[i]
    }
    const highRatio = total > 0 ? high / total : 0

    const now = Date.now()
    if (rms > 0.18) {
      this.loudFrames++
    } else {
      this.loudFrames = Math.max(0, this.loudFrames - 1)
    }

    if (this.loudFrames >= 6 && now - this.lastAlert > 8000) {
      this.lastAlert = now
      let kind: DistressEvent['kind'] = 'loud'
      if (highRatio > 0.55) kind = 'whine'
      else if (rms > 0.35) kind = 'bark'
      this.onEvent({ kind, level: Math.round(rms * 100) })
      this.loudFrames = 0
    }

    this.raf = requestAnimationFrame(this.loop)
  }

  stop() {
    cancelAnimationFrame(this.raf)
    try {
      this.ctx?.close()
    } catch {
      /* ignore */
    }
    this.ctx = null
    this.analyser = null
  }
}
