/**
 * Keeps an old Android 10/11 tablet screen awake so Chrome doesn't suspend
 * WebRTC camera streaming or audio distress detection.
 * Uses native Screen Wake Lock API when available, plus a tiny silent canvas-video
 * fallback for older Android 10 WebViews / Chrome versions.
 */
export class WakeLockManager {
  private sentinel: WakeLockSentinel | null = null
  private fallbackVideo: HTMLVideoElement | null = null
  private active = false
  private onStateChange?: (locked: boolean) => void

  constructor(onStateChange?: (locked: boolean) => void) {
    this.onStateChange = onStateChange
  }

  async enable(): Promise<boolean> {
    this.active = true
    document.addEventListener('visibilitychange', this.handleVisibility)

    const nativeOk = await this.requestNativeLock()
    if (!nativeOk) {
      this.startFallbackVideo()
    }
    this.onStateChange?.(this.isLocked)
    return this.isLocked
  }

  get isLocked(): boolean {
    return Boolean(this.sentinel) || Boolean(this.fallbackVideo && !this.fallbackVideo.paused)
  }

  private async requestNativeLock(): Promise<boolean> {
    try {
      const nav = navigator as Navigator & {
        wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> }
      }
      if (!nav.wakeLock) return false
      this.sentinel = await nav.wakeLock.request('screen')
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null
        this.onStateChange?.(this.isLocked)
      })
      return true
    } catch {
      return false
    }
  }

  private startFallbackVideo() {
    try {
      if (this.fallbackVideo) {
        this.fallbackVideo.play().catch(() => {})
        return
      }
      const canvas = document.createElement('canvas')
      canvas.width = 2
      canvas.height = 2
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, 2, 2)
      }
      const stream = canvas.captureStream ? canvas.captureStream(1) : null
      if (!stream) return

      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.loop = true
      video.srcObject = stream
      video.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0.001;pointer-events:none;bottom:0;left:0;'
      document.body.appendChild(video)
      video.play().catch(() => {})
      this.fallbackVideo = video
    } catch {
      // ignore
    }
  }

  private handleVisibility = async () => {
    if (!this.active || document.visibilityState !== 'visible') return
    if (!this.sentinel) {
      await this.requestNativeLock()
      this.onStateChange?.(this.isLocked)
    }
  }

  disable() {
    this.active = false
    document.removeEventListener('visibilitychange', this.handleVisibility)
    if (this.sentinel) {
      this.sentinel.release().catch(() => {})
      this.sentinel = null
    }
    if (this.fallbackVideo) {
      try {
        const s = this.fallbackVideo.srcObject as MediaStream | null
        s?.getTracks().forEach((t) => t.stop())
        this.fallbackVideo.pause()
        this.fallbackVideo.remove()
      } catch {
        // ignore
      }
      this.fallbackVideo = null
    }
    this.onStateChange?.(false)
  }
}
