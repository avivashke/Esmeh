/**
 * Notification helpers:
 * 1. In-browser / PWA Notification API
 * 2. Gentle synthesized alert chime + vibration when Viewer is open
 * 3. Optional background push via ntfy.sh (works on iPhone & Samsung even when screen is locked!)
 */

export async function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  if (Notification.permission === 'granted') return 'granted'
  if (Notification.permission === 'denied') return 'denied'
  try {
    return await Notification.requestPermission()
  } catch {
    return 'default'
  }
}

export function showBrowserNotification(title: string, body: string) {
  if (typeof window === 'undefined' || !('Notification' in window)) return
  if (Notification.permission !== 'granted') return
  try {
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      badge: '/pwa-192x192.png',
      tag: 'esmeh-dog-alert'
    })
  } catch {
    // Some Android Chrome versions require ServiceWorkerRegistration.showNotification
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.ready
        .then((reg) => {
          reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            tag: 'esmeh-dog-alert'
          })
        })
        .catch(() => {})
    }
  }
}

export function playAlertChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const freqs = [660, 880]
    freqs.forEach((f, idx) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.value = f
      gain.gain.setValueAtTime(0.001, now + idx * 0.14)
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.14 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.14)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start(now + idx * 0.14)
      osc.stop(now + idx * 0.14 + 0.16)
    })
    window.setTimeout(() => ctx.close().catch(() => {}), 600)
  } catch {
    // ignore autoplay blocks
  }

  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([160, 80, 160])
    } catch {
      // ignore
    }
  }
}

export async function sendNtfyPush(opts: {
  ntfyTopic: string
  title: string
  message: string
  kind?: string
}): Promise<boolean> {
  const topic = opts.ntfyTopic.trim().replace(/[^a-zA-Z0-9_-]/g, '')
  if (!topic) return false

  const priority = opts.kind === 'whine' || opts.kind === 'howl' ? 'urgent' : 'high'
  const tags = opts.kind === 'bark' ? 'dog,loud_sound' : 'dog,rotating_light'

  // Try same-origin /api/notify relay first (works on Cloudflare Pages & Workers)
  try {
    const res = await fetch('/api/notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ntfyTopic: topic,
        title: opts.title,
        message: opts.message,
        priority,
        tags
      })
    })
    if (res.ok) return true
  } catch {
    // fallback to direct fetch
  }

  try {
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: opts.title,
        Priority: priority,
        Tags: tags
      },
      body: opts.message
    })
    return res.ok
  } catch {
    return false
  }
}
