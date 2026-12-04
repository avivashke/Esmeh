import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  Camera,
  Eye,
  Home as HomeIcon,
  Mic,
  Moon,
  Play,
  QrCode,
  RefreshCw,
  Settings,
  Sun,
  Trash2,
  Volume2,
  Wifi
} from 'lucide-react'
import QrModal from '../components/QrModal'
import { DistressDetector, DistressEvent } from '../lib/audioAnalysis'
import { sendNtfyPush, showBrowserNotification } from '../lib/notify'
import {
  DeviceTelemetry,
  DogAlert,
  SignalingClient,
  SignalingTransport,
  SignalMsg
} from '../lib/signaling'
import {
  generateNtfyTopic,
  isValidSnapshotDataUri,
  loadSettings,
  readRoomParamsFromLocation,
  saveSettings,
  SensitivityLevel,
  VideoQuality
} from '../lib/storage'
import { WakeLockManager } from '../lib/wakeLock'
import { fetchIceServers, PeerSession } from '../lib/webrtc'

const SIGNALING_URL = import.meta.env.VITE_SIGNALING_URL || ''

type BatteryManagerLike = {
  level: number
  charging: boolean
  addEventListener: (ev: string, fn: () => void) => void
  removeEventListener: (ev: string, fn: () => void) => void
}

async function acquireTabletStream(
  facingMode: 'environment' | 'user',
  quality: VideoQuality
): Promise<MediaStream> {
  const width = quality === 'hd' ? 1280 : 640
  const height = quality === 'hd' ? 720 : 360
  const frameRate = quality === 'hd' ? 24 : 18

  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  }

  const attempts: MediaStreamConstraints[] = [
    {
      video: { facingMode: { ideal: facingMode }, width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: frameRate } },
      audio: audioConstraints
    },
    {
      video: { facingMode: facingMode === 'environment' ? 'user' : 'environment' },
      audio: audioConstraints
    },
    { video: true, audio: true },
    { video: true, audio: false }
  ]

  let lastErr: unknown = null
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints)
    } catch (err) {
      lastErr = err
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('לא ניתן להפעיל מצלמה או מיקרופון')
}

export default function Device() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const saved = loadSettings()
  const locParams = readRoomParamsFromLocation(params)

  const room = (locParams.room || saved.room).trim()
  const pin = (locParams.pin ?? saved.pin ?? '').trim()

  useEffect(() => {
    if (window.location.search || window.location.hash) {
      window.history.replaceState(null, '', '/device')
    }
  }, [])

  const [lawfulConsent, setLawfulConsent] = useState(Boolean(saved.lawfulMonitoringConsent))

  const [started, setStarted] = useState(false)
  const [status, setStatus] = useState('מוכן להפעלה — לחץ להפעלת מצלמה ורמקול')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [transport, setTransport] = useState<SignalingTransport | null>(null)
  const [viewers, setViewers] = useState(0)
  const [audioLevel, setAudioLevel] = useState(0)
  const [alerts, setAlerts] = useState<DogAlert[]>([])
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>(saved.facingMode)
  const [quality, setQuality] = useState<VideoQuality>(saved.quality)
  const [sensitivity, setSensitivity] = useState<SensitivityLevel>(saved.sensitivity)
  const [speakerBoost, setSpeakerBoost] = useState<number>(saved.speakerBoost || 1.5)
  const [ntfyTopic, setNtfyTopic] = useState<string>(saved.ntfyTopic || '')
  const [dimmed, setDimmed] = useState(false)
  const [hasWakeLock, setHasWakeLock] = useState(false)
  const [talkingPeer, setTalkingPeer] = useState<string | null>(null)
  const [battery, setBattery] = useState<{ level?: number; charging?: boolean }>({})
  const [showQr, setShowQr] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })
  )

  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const sessionsRef = useRef<Map<string, PeerSession>>(new Map())
  const talkAudioContainerRef = useRef<HTMLDivElement>(null)
  const talkAudioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map())
  const speakerCtxRef = useRef<AudioContext | null>(null)
  const speakerGainRef = useRef<GainNode | null>(null)
  const signalingRef = useRef<SignalingClient | null>(null)
  const detectorRef = useRef<DistressDetector | null>(null)
  const wakeLockRef = useRef<WakeLockManager | null>(null)
  const iceServersRef = useRef<RTCIceServer[]>([])

  // Keep latest values accessible inside callbacks without re-subscribing
  const stateRef = useRef({
    facingMode,
    quality,
    sensitivity,
    dimmed,
    ntfyTopic,
    battery,
    audioLevel,
    talkingPeer,
    hasWakeLock,
    speakerBoost
  })
  stateRef.current = {
    facingMode,
    quality,
    sensitivity,
    dimmed,
    ntfyTopic,
    battery,
    audioLevel,
    talkingPeer,
    hasWakeLock,
    speakerBoost
  }

  useEffect(() => {
    saveSettings({ room, pin, role: 'device', configured: true })
  }, [room, pin])

  useEffect(() => {
    const t = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }))
    }, 15000)
    return () => window.clearInterval(t)
  }, [])

  // Monitor tablet battery on Android Chrome
  useEffect(() => {
    let bm: BatteryManagerLike | null = null
    const navAny = navigator as Navigator & { getBattery?: () => Promise<BatteryManagerLike> }
    if (!navAny.getBattery) return

    const update = () => {
      if (!bm) return
      setBattery({ level: Math.round(bm.level * 100), charging: bm.charging })
    }

    navAny
      .getBattery()
      .then((b) => {
        bm = b
        update()
        b.addEventListener('levelchange', update)
        b.addEventListener('chargingchange', update)
      })
      .catch(() => {})

    return () => {
      if (bm) {
        bm.removeEventListener('levelchange', update)
        bm.removeEventListener('chargingchange', update)
      }
    }
  }, [])

  const broadcastTelemetry = useCallback(() => {
    const sig = signalingRef.current
    if (!sig) return
    const s = stateRef.current
    const data: DeviceTelemetry = {
      batteryLevel: s.battery.level,
      charging: s.battery.charging,
      audioLevel: s.audioLevel,
      facingMode: s.facingMode,
      quality: s.quality,
      sensitivity: s.sensitivity,
      dimmed: s.dimmed,
      talkingPeer: s.talkingPeer,
      hasWakeLock: s.hasWakeLock
    }
    sig.send({ type: 'telemetry', data })
  }, [])

  const captureSnapshot = useCallback((): string | undefined => {
    const v = videoRef.current
    if (!v || v.videoWidth === 0 || v.videoHeight === 0) return undefined
    try {
      const targetW = 320
      const targetH = Math.round((v.videoHeight / v.videoWidth) * targetW)
      const canvas = document.createElement('canvas')
      canvas.width = targetW
      canvas.height = targetH
      const ctx = canvas.getContext('2d')
      if (!ctx) return undefined
      ctx.drawImage(v, 0, 0, targetW, targetH)
      return canvas.toDataURL('image/jpeg', 0.55)
    } catch {
      return undefined
    }
  }, [])

  const playOwnerAttentionChime = useCallback(() => {
    try {
      const ctx = speakerCtxRef.current
      if (!ctx) return
      if (ctx.state === 'suspended') ctx.resume().catch(() => {})
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(523.25, ctx.currentTime)
      osc.frequency.exponentialRampToValueAtTime(659.25, ctx.currentTime + 0.12)
      gain.gain.setValueAtTime(0.001, ctx.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + 0.03)
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16)
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.start()
      osc.stop(ctx.currentTime + 0.18)
    } catch {
      // ignore
    }
  }, [])

  const attachTalkAudioForPeer = useCallback((peerId: string, remoteStream: MediaStream) => {
    // Remove old element if exists
    const existing = talkAudioElsRef.current.get(peerId)
    if (existing) {
      existing.srcObject = null
      existing.remove()
      talkAudioElsRef.current.delete(peerId)
    }

    const audio = document.createElement('audio')
    audio.autoplay = true
    audio.setAttribute('playsinline', 'true')
    audio.srcObject = remoteStream
    audio.volume = 1.0

    // Route through Web Audio GainNode when speaker boost > 1 for quiet old tablets
    try {
      const ctx = speakerCtxRef.current
      if (ctx) {
        if (ctx.state === 'suspended') ctx.resume().catch(() => {})
        const src = ctx.createMediaStreamSource(remoteStream)
        const gain = ctx.createGain()
        gain.gain.value = stateRef.current.speakerBoost
        src.connect(gain)
        gain.connect(ctx.destination)
        speakerGainRef.current = gain
        // Mute HTML element so we don't double-play, while keeping srcObject active (Chrome WebRTC requirement!)
        audio.muted = true
      }
    } catch {
      audio.muted = false
    }

    talkAudioContainerRef.current?.appendChild(audio)
    talkAudioElsRef.current.set(peerId, audio)
    audio.play().catch(() => {})
  }, [])

  const applyCameraOrQuality = useCallback(
    async (nextFacing: 'environment' | 'user', nextQuality: VideoQuality) => {
      try {
        // Stop existing tracks first (Android 10/11 cameras often fail if old stream isn't released!)
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t) => t.stop())
        }
        const newStream = await acquireTabletStream(nextFacing, nextQuality)
        streamRef.current = newStream
        if (videoRef.current) {
          videoRef.current.srcObject = newStream
          await videoRef.current.play().catch(() => {})
        }
        detectorRef.current?.attach(newStream)

        // Seamlessly swap tracks on every connected viewer!
        for (const session of sessionsRef.current.values()) {
          await session.replaceDeviceTracks(newStream).catch(() => {})
        }

        setFacingMode(nextFacing)
        setQuality(nextQuality)
        saveSettings({ facingMode: nextFacing, quality: nextQuality })
        window.setTimeout(broadcastTelemetry, 200)
      } catch (err) {
        setErrorMsg(`שגיאה בהחלפת מצלמה: ${err instanceof Error ? err.message : String(err)}`)
      }
    },
    [broadcastTelemetry]
  )

  const createOfferForViewer = useCallback(
    async (viewerPeerId: string) => {
      const sig = signalingRef.current
      if (!sig) return

      // Clean up previous session for this peer if reconnecting
      const prev = sessionsRef.current.get(viewerPeerId)
      if (prev) {
        prev.close()
        sessionsRef.current.delete(viewerPeerId)
      }

      const session = new PeerSession(iceServersRef.current, {
        onIceCandidate: (candidate) => {
          sig.send({ type: 'ice', candidate, to: viewerPeerId })
        },
        onRemoteStream: (remote) => {
          attachTalkAudioForPeer(viewerPeerId, remote)
        },
        onIceStateChange: (iceState) => {
          if (iceState === 'failed') {
            session
              .createOffer(true)
              .then((offer) => sig.send({ type: 'offer', sdp: offer, to: viewerPeerId }))
              .catch(() => {})
          }
        }
      })

      sessionsRef.current.set(viewerPeerId, session)
      setViewers(sessionsRef.current.size)

      if (streamRef.current) {
        session.attachDeviceStream(streamRef.current)
      }

      const offer = await session.createOffer(false)
      sig.send({ type: 'offer', sdp: offer, to: viewerPeerId })
      broadcastTelemetry()
    },
    [attachTalkAudioForPeer, broadcastTelemetry]
  )

  const startMonitoring = async () => {
    setErrorMsg(null)
    setStatus('מפעיל מצלמה, מיקרופון ורמקול…')

    try {
      // 1. Unlock AudioContext & speaker playback INSIDE the user tap gesture (critical for Android 10/11 Chrome!)
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (!speakerCtxRef.current) {
        speakerCtxRef.current = new AudioCtx()
      }
      if (speakerCtxRef.current.state === 'suspended') {
        await speakerCtxRef.current.resume().catch(() => {})
      }

      // 2. Acquire camera + mic with graceful Android 10/11 fallback
      const stream = await acquireTabletStream(facingMode, quality)
      streamRef.current = stream
      setStarted(true)

      // Attach preview video once rendered
      window.setTimeout(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current
          videoRef.current.play().catch(() => {})
        }
      }, 50)

      // 3. Keep screen awake on Android 10/11
      const wl = new WakeLockManager((locked) => setHasWakeLock(locked))
      wakeLockRef.current = wl
      await wl.enable()

      // 4. Fetch STUN/TURN ICE servers
      const ice = await fetchIceServers(loadSettings().customTurn)
      iceServersRef.current = ice.iceServers

      // 5. Start smart dog distress audio analyzer
      const detector = new DistressDetector({
        sensitivity,
        onLevel: (lvl) => setAudioLevel(lvl),
        onEvent: (evt: DistressEvent) => {
          const snapshot = captureSnapshot()
          const entry: DogAlert = {
            id: Date.now(),
            kind: evt.kind,
            message: `${evt.labelHe} — ${evt.descriptionHe}`,
            level: evt.level,
            timestamp: Date.now(),
            snapshot
          }
          setAlerts((prev) => [entry, ...prev].slice(0, 30))
          signalingRef.current?.send({
            type: 'alert',
            id: entry.id,
            kind: entry.kind,
            message: entry.message,
            level: entry.level,
            timestamp: entry.timestamp,
            snapshot: entry.snapshot
          })
          showBrowserNotification(`Esmeh — ${evt.labelHe}`, evt.descriptionHe)
          if (stateRef.current.ntfyTopic) {
            void sendNtfyPush({
              ntfyTopic: stateRef.current.ntfyTopic,
              title: `Esmeh: ${evt.labelHe}`,
              message: `${evt.descriptionHe} (עוצמה ${evt.level}%)`,
              kind: evt.kind
            })
          }
        }
      })
      detector.attach(stream)
      detectorRef.current = detector

      // 6. Connect Signaling (auto-selects Cloudflare DO or encrypted zero-config fallback)
      const sig = new SignalingClient({ url: SIGNALING_URL, room, pin, role: 'device' })
      signalingRef.current = sig

      sig.on(async (msg: SignalMsg) => {
        if (msg.type === 'ready') {
          setTransport(msg.transport)
          setStatus('פעיל ומוכן — ממתין לחיבור מהטלפון')
          broadcastTelemetry()
          return
        }

        if (msg.type === 'disconnected') {
          setStatus('מתחבר מחדש לשרת…')
          return
        }

        if (msg.type === 'alert-history') {
          setAlerts((prev) => (prev.length > 0 ? prev : msg.alerts))
          return
        }

        if (msg.type === 'peer-joined' && msg.role === 'viewer') {
          await createOfferForViewer(msg.peerId)
          return
        }

        if (msg.type === 'peer-left') {
          const session = sessionsRef.current.get(msg.peerId)
          if (session) {
            session.close()
            sessionsRef.current.delete(msg.peerId)
            setViewers(sessionsRef.current.size)
          }
          const a = talkAudioElsRef.current.get(msg.peerId)
          if (a) {
            a.srcObject = null
            a.remove()
            talkAudioElsRef.current.delete(msg.peerId)
          }
          if (stateRef.current.talkingPeer === msg.peerId) {
            setTalkingPeer(null)
            detectorRef.current?.setOwnerTalking(false)
          }
          return
        }

        if (msg.type === 'answer' && msg.from && msg.sdp) {
          const session = sessionsRef.current.get(msg.from)
          if (session) await session.acceptAnswer(msg.sdp)
          return
        }

        if (msg.type === 'ice' && msg.from && msg.candidate) {
          const session = sessionsRef.current.get(msg.from)
          if (session) await session.addIceCandidate(msg.candidate)
          return
        }

        // Fallback renegotiation offer from viewer if needed
        if (msg.type === 'offer' && msg.from && msg.sdp) {
          let session = sessionsRef.current.get(msg.from)
          if (!session) {
            session = new PeerSession(iceServersRef.current, {
              onIceCandidate: (candidate) => {
                sig.send({ type: 'ice', candidate, to: msg.from })
              },
              onRemoteStream: (remote) => {
                attachTalkAudioForPeer(msg.from, remote)
              }
            })
            sessionsRef.current.set(msg.from, session)
            setViewers(sessionsRef.current.size)
            if (streamRef.current) session.attachDeviceStream(streamRef.current)
          }
          const answer = await session.acceptOfferAndCreateAnswer(msg.sdp)
          sig.send({ type: 'answer', sdp: answer, to: msg.from })
          return
        }

        if (msg.type === 'talk-state' && msg.from) {
          if (msg.active) {
            setTalkingPeer(msg.from)
            detectorRef.current?.setOwnerTalking(true)
            playOwnerAttentionChime()
          } else {
            setTalkingPeer((cur) => (cur === msg.from ? null : cur))
            detectorRef.current?.setOwnerTalking(false)
          }
          broadcastTelemetry()
          return
        }

        if (msg.type === 'cmd' && msg.from) {
          const { command } = msg
          if (command.action === 'switch-camera') {
            const next = stateRef.current.facingMode === 'environment' ? 'user' : 'environment'
            await applyCameraOrQuality(next, stateRef.current.quality)
          } else if (command.action === 'set-quality') {
            await applyCameraOrQuality(stateRef.current.facingMode, command.quality)
          } else if (command.action === 'set-sensitivity') {
            setSensitivity(command.sensitivity)
            detectorRef.current?.setSensitivity(command.sensitivity)
            saveSettings({ sensitivity: command.sensitivity })
            window.setTimeout(broadcastTelemetry, 100)
          } else if (command.action === 'toggle-dim') {
            setDimmed((d) => !d)
            window.setTimeout(broadcastTelemetry, 100)
          } else if (command.action === 'request-offer') {
            await createOfferForViewer(msg.from)
          }
        }
      })

      await sig.connect()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
      setStatus('לא ניתן להפעיל מצלמה/מיקרופון')
      setStarted(false)
    }
  }

  // Periodic telemetry broadcast while active
  useEffect(() => {
    if (!started) return
    const timer = window.setInterval(broadcastTelemetry, 4000)
    return () => window.clearInterval(timer)
  }, [started, broadcastTelemetry])

  // Update speaker gain live
  useEffect(() => {
    if (speakerGainRef.current) {
      speakerGainRef.current.gain.value = speakerBoost
    }
    saveSettings({ speakerBoost })
  }, [speakerBoost])

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      detectorRef.current?.stop()
      wakeLockRef.current?.disable()
      signalingRef.current?.close()
      sessionsRef.current.forEach((s) => s.close())
      sessionsRef.current.clear()
      talkAudioElsRef.current.forEach((a) => {
        a.srcObject = null
        a.remove()
      })
      talkAudioElsRef.current.clear()
      speakerCtxRef.current?.close().catch(() => {})
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop())
      }
    }
  }, [])

  const updateSensitivity = (next: SensitivityLevel) => {
    setSensitivity(next)
    detectorRef.current?.setSensitivity(next)
    saveSettings({ sensitivity: next })
    window.setTimeout(broadcastTelemetry, 100)
  }

  const updateNtfy = (topic: string) => {
    const clean = topic.trim().replace(/[^a-zA-Z0-9_-]/g, '')
    setNtfyTopic(clean)
    saveSettings({ ntfyTopic: clean })
  }

  const testPushAlert = async () => {
    if (!ntfyTopic) return
    await sendNtfyPush({
      ntfyTopic,
      title: 'Esmeh — בדיקת התראה',
      message: 'ההתראות מהטאבלט בבית עובדות מעולה! 🐾',
      kind: 'bark'
    })
  }

  return (
    <main id="main-content" tabIndex={-1} className="page device-page">
      {/* Hidden container for unlocked talk-back audio elements */}
      <div ref={talkAudioContainerRef} style={{ display: 'none' }} />

      {/* OLED / Night Dim Overlay */}
      {started && dimmed && (
        <div
          className="dim-overlay"
          role="button"
          tabIndex={0}
          aria-label="מסך כהה פעיל — לחץ להארת המסך"
          onClick={() => setDimmed(false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape') {
              e.preventDefault()
              setDimmed(false)
            }
          }}
        >
          <div className="dim-content">
            <div className="dim-clock">{clock}</div>
            <div className="dim-status" role="status" aria-live="polite">
              <span className="pulse-dot" />
              <span>Esmeh מנטר ברקע • {viewers} צופים מחוברים</span>
            </div>
            {talkingPeer && (
              <div className="dim-talking">
                <Volume2 size={22} aria-hidden="true" />
                <span>הבעלים מדבר עכשיו…</span>
              </div>
            )}
            <p className="dim-hint">גע בכל מקום במסך או לחץ Enter להארה</p>
          </div>
        </div>
      )}

      <header className="topbar">
        <div className="topbar-right">
          <button type="button" className="icon-btn ghost" onClick={() => nav('/?setup=1')} aria-label="חזרה למסך ראשי" title="מסך ראשי">
            <HomeIcon size={18} aria-hidden="true" />
          </button>
          <div>
            <h1>מצב טאבלט</h1>
            <span className="subline">חדר: {room}</span>
          </div>
        </div>
        <div className="topbar-left">
          {battery.level !== undefined && (
            <span className="pill">
              {battery.charging && <BatteryCharging size={14} aria-hidden="true" />}
              <span>{battery.level}%</span>
            </span>
          )}
          <span className={`pill ${viewers > 0 ? 'pill-ok' : ''}`} aria-label={`${viewers} צופים מחוברים`}>
            <Eye size={14} aria-hidden="true" />
            <span>{viewers}</span>
          </span>
          <button type="button" className="icon-btn" onClick={() => setShowQr(true)} aria-label="חבר טלפון ב-QR" title="חבר טלפון ב-QR">
            <QrCode size={18} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            onClick={() => setShowSettings((s) => !s)}
            aria-label="פתח הגדרות טאבלט"
            aria-expanded={showSettings}
            title="הגדרות"
          >
            <Settings size={18} aria-hidden="true" />
          </button>
        </div>
      </header>

      {!started ? (
        <div className="card start-gate">
          <div className="start-icon">
            <Camera size={38} aria-hidden="true" />
          </div>
          <h2>הפעלת עמדת הניטור בטאבלט</h2>
          <p className="muted">
            לחיצה אחת תפעיל את המצלמה, המיקרופון, הרמקול לדיבור מרחוק, ותמנע מהמסך להיכבות.
          </p>

          <label className="checkbox-row consent-gate-box" style={{ textAlign: 'right' }}>
            <input
              type="checkbox"
              checked={lawfulConsent}
              onChange={(e) => {
                setLawfulConsent(e.target.checked)
                saveSettings({ lawfulMonitoringConsent: e.target.checked })
                if (e.target.checked) setErrorMsg(null)
              }}
            />
            <span>
              <strong>הצהרה לפי חוק האזנת סתר וחוק הגנת הפרטיות:</strong> הניטור מתבצע בביתי הפרטי לניטור חיית המחמד בלבד ובידיעת כל בני הבית.
            </span>
          </label>

          {errorMsg && (
            <div role="alert" className="error-box">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}

          <button
            type="button"
            className="btn btn-accent btn-lg full"
            onClick={() => {
              if (!lawfulConsent) {
                setErrorMsg('יש לאשר תחילה את הצהרת הניטור החוקי לפני הפעלת מצלמה ומיקרופון.')
                return
              }
              void startMonitoring()
            }}
          >
            <Play size={20} aria-hidden="true" />
            <span>הפעל מצלמת ניטור עכשיו</span>
          </button>

          <button className="btn btn-secondary full" onClick={() => setShowQr(true)}>
            <QrCode size={18} />
            <span>הצג קוד QR לחיבור האייפון / הסמסונג</span>
          </button>

          <div className="tips-inline">
            טיפ לטאבלט אנדרואיד 10/11: חבר למטען, ודא שעוצמת המדיה בטאבלט על מקסימום, והשתמש בדפדפן Chrome.
          </div>
        </div>
      ) : (
        <>
          <div className="video-stage">
            <video ref={videoRef} autoPlay playsInline muted className="video-el" />

            <div className="video-hud-top">
              <span className="hud-pill live">
                <span className="pulse-dot" />
                <span>מצלם בבית</span>
              </span>
              <span className="hud-pill">
                <Wifi size={13} />
                <span>{transport === 'cloudflare-do' ? 'Cloudflare' : 'מוצפן'}</span>
              </span>
              {hasWakeLock && <span className="hud-pill">מסך ער</span>}
            </div>

            {talkingPeer && (
              <div className="talking-banner">
                <Volume2 size={22} />
                <span>הבעלים מדבר מהטלפון…</span>
              </div>
            )}

            <div
              className="audio-meter-wrap"
              title="עוצמת קול בחדר"
              role="meter"
              aria-label="עוצמת קול בחדר"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(Math.min(100, audioLevel))}
            >
              <Mic size={13} />
              <div className="audio-meter-track">
                <div
                  className={`audio-meter-fill ${audioLevel > 60 ? 'high' : ''}`}
                  style={{ width: `${Math.min(100, audioLevel)}%` }}
                />
              </div>
            </div>
          </div>

          <div className="control-strip">
            <button
              className="ctrl-btn"
              onClick={() => void applyCameraOrQuality(facingMode === 'environment' ? 'user' : 'environment', quality)}
            >
              <RefreshCw size={18} />
              <span>{facingMode === 'environment' ? 'מצלמה אחורית' : 'מצלמה קדמית'}</span>
            </button>

            <button className="ctrl-btn" onClick={() => setDimmed((d) => !d)}>
              {dimmed ? <Sun size={18} /> : <Moon size={18} />}
              <span>מסך כהה</span>
            </button>

            <button className="ctrl-btn accent-outline" onClick={() => setShowQr(true)}>
              <QrCode size={18} />
              <span>חבר טלפון</span>
            </button>

            <button
              className="ctrl-btn"
              onClick={() => void applyCameraOrQuality(facingMode, quality === 'hd' ? 'low' : 'hd')}
            >
              <Camera size={18} />
              <span>{quality === 'hd' ? 'איכות HD' : 'חיסכון נתונים'}</span>
            </button>
          </div>
        </>
      )}

      {showSettings && (
        <div className="card settings-panel">
          <h3>הגדרות טאבלט והתראות חכמות</h3>

          <div className="field">
            <label>רגישות זיהוי מצוקה (נביחות / יללות / בכי)</label>
            <div className="seg-control">
              {(
                [
                  ['off', 'כבוי'],
                  ['low', 'נמוכה'],
                  ['medium', 'בינונית'],
                  ['high', 'גבוהה']
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  aria-pressed={sensitivity === val}
                  className={sensitivity === val ? 'active' : ''}
                  onClick={() => updateSensitivity(val)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <label htmlFor="speaker-boost-range">הגברת רמקול טאבלט לדיבור מרחוק: {Math.round(speakerBoost * 100)}%</label>
            <input
              id="speaker-boost-range"
              type="range"
              min="1"
              max="2.5"
              step="0.1"
              value={speakerBoost}
              onChange={(e) => setSpeakerBoost(Number(e.target.value))}
            />
          </div>

          <div className="field">
            <label htmlFor="ntfy-topic-input">
              <Bell size={14} aria-hidden="true" style={{ verticalAlign: 'middle', marginLeft: 4 }} />
              התראות פוש לנייד גם כשהמסך כבוי (ntfy.sh חינמי)
            </label>
            <div className="input-row">
              <input
                id="ntfy-topic-input"
                value={ntfyTopic}
                onChange={(e) => updateNtfy(e.target.value)}
                placeholder="לדוגמה: esmeh-dog-9821abcdef"
                spellCheck={false}
              />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => updateNtfy(generateNtfyTopic(room))}
              >
                צור ערוץ
              </button>
            </div>
            <p className="muted small">
              התקן את האפליקציה החינמית <strong>ntfy</strong> באייפון ובסמסונג והירשם לאותו שם ערוץ — תקבל התראה מיידית בכל נביחה או יללה גם כשהאפליקציה סגורה!
            </p>
            {ntfyTopic && (
              <button type="button" className="btn btn-secondary" onClick={() => void testPushAlert()}>
                שלח התראת בדיקה לנייד
              </button>
            )}
          </div>
        </div>
      )}

      <section className="card alerts-card">
        <div className="alerts-header">
          <h3>יומן התראות מצוקה</h3>
          {alerts.length > 0 && (
            <button
              className="text-btn"
              onClick={() => {
                setAlerts([])
                signalingRef.current?.send({ type: 'clear-alerts' })
              }}
            >
              <Trash2 size={14} />
              <span>נקה</span>
            </button>
          )}
        </div>
        {alerts.length === 0 ? (
          <p className="muted">שקט בבית כרגע — לא זוהו צלילי מצוקה 🐾</p>
        ) : (
          <ul className="alerts-list">
            {alerts.map((a) => (
              <li key={a.id} className={`alert-item kind-${a.kind}`}>
                <div className="alert-text">
                  <strong>{a.message}</strong>
                  <span className="muted small">
                    {new Date(a.timestamp).toLocaleTimeString('he-IL', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit'
                    })}
                    {a.level ? ` • עוצמה ${a.level}%` : ''}
                  </span>
                </div>
                {isValidSnapshotDataUri(a.snapshot) && <img src={a.snapshot} alt="תמונה מרגע ההתראה" className="alert-thumb" />}
              </li>
            ))}
          </ul>
        )}
      </section>

      <p className="status-footer" role="status" aria-live="polite">{status}</p>

      {showQr && (
        <QrModal room={room} pin={pin} ntfyTopic={ntfyTopic} onClose={() => setShowQr(false)} />
      )}
    </main>
  )
}
