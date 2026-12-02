import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  BatteryCharging,
  Bell,
  BellOff,
  Camera,
  Home as HomeIcon,
  Mic,
  MicOff,
  Moon,
  QrCode,
  Radio,
  RefreshCw,
  Settings,
  SwitchCamera,
  Volume2,
  VolumeX,
  Wifi
} from 'lucide-react'
import InstallBanner from '../components/InstallBanner'
import QrModal from '../components/QrModal'
import { playAlertChime, requestNotificationPermission, showBrowserNotification } from '../lib/notify'
import {
  DeviceTelemetry,
  DogAlert,
  RemoteCommand,
  SignalingClient,
  SignalingTransport,
  SignalMsg
} from '../lib/signaling'
import { loadSettings, saveSettings, SensitivityLevel } from '../lib/storage'
import { createSilentAudioTrack, fetchIceServers, PeerSession } from '../lib/webrtc'

const SIGNALING_URL = import.meta.env.VITE_SIGNALING_URL || ''

export default function Viewer() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const saved = loadSettings()

  const room = (params.get('room') || saved.room || 'home').trim()
  const pin = (params.get('pin') ?? saved.pin ?? '').trim()
  const urlNtfy = params.get('ntfy') || saved.ntfyTopic || ''

  const [status, setStatus] = useState('מתחבר לשרת…')
  const [transport, setTransport] = useState<SignalingTransport | null>(null)
  const [deviceOnline, setDeviceOnline] = useState(false)
  const [streamReady, setStreamReady] = useState(false)
  const [muted, setMuted] = useState(false)
  const [needsAudioTap, setNeedsAudioTap] = useState(false)
  const [talking, setTalking] = useState(false)
  const [handsFree, setHandsFree] = useState(false)
  const [talkError, setTalkError] = useState<string | null>(null)
  const [alerts, setAlerts] = useState<DogAlert[]>([])
  const [alertsMuted, setAlertsMuted] = useState(false)
  const [telemetry, setTelemetry] = useState<DeviceTelemetry>({})
  const [showQr, setShowQr] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [expandedSnap, setExpandedSnap] = useState<string | null>(null)
  const [hasTurn, setHasTurn] = useState(false)
  const [turnUrl, setTurnUrl] = useState(saved.customTurn?.url || '')
  const [turnUser, setTurnUser] = useState(saved.customTurn?.username || '')
  const [turnPass, setTurnPass] = useState(saved.customTurn?.credential || '')

  const videoRef = useRef<HTMLVideoElement>(null)
  const sessionRef = useRef<PeerSession | null>(null)
  const signalingRef = useRef<SignalingClient | null>(null)
  const devicePeerRef = useRef<string | null>(null)
  const iceServersRef = useRef<RTCIceServer[]>([])
  const micStreamRef = useRef<MediaStream | null>(null)
  const silentAudioRef = useRef<{ track: MediaStreamTrack; cleanup: () => void } | null>(null)
  const talkingRef = useRef(false)
  const alertsMutedRef = useRef(false)
  alertsMutedRef.current = alertsMuted

  // Auto-save pairing params from QR link so next visit requires ZERO typing!
  useEffect(() => {
    saveSettings({
      room,
      pin,
      ntfyTopic: urlNtfy,
      role: 'viewer',
      configured: true
    })
  }, [room, pin, urlNtfy])

  const sendCommand = useCallback((command: RemoteCommand) => {
    const sig = signalingRef.current
    const target = devicePeerRef.current
    if (!sig || !target) return
    sig.send({ type: 'cmd', command, to: target })
  }, [])

  const attachVideoStream = useCallback(async (remote: MediaStream) => {
    const video = videoRef.current
    if (!video) return
    if (video.srcObject !== remote) {
      video.srcObject = remote
    }
    setStreamReady(true)
    setStatus('מחובר בלייב 🐾')

    // iOS Safari autoplay policy: try unmuted first; if blocked, start muted + show glowing Tap-to-Unmute overlay
    video.muted = false
    try {
      await video.play()
      setMuted(false)
      setNeedsAudioTap(false)
    } catch {
      video.muted = true
      setMuted(true)
      setNeedsAudioTap(true)
      try {
        await video.play()
      } catch {
        // wait for user tap
      }
    }
  }, [])

  useEffect(() => {
    let mounted = true
    let signaling: SignalingClient | null = null
    let disconnectTimer: number | null = null

    async function start() {
      const ice = await fetchIceServers(loadSettings().customTurn)
      if (!mounted) return
      iceServersRef.current = ice.iceServers
      setHasTurn(ice.hasTurn)

      signaling = new SignalingClient({ url: SIGNALING_URL, room, pin, role: 'viewer' })
      signalingRef.current = signaling

      signaling.on(async (msg: SignalMsg) => {
        if (!mounted) return

        if (msg.type === 'ready') {
          setTransport(msg.transport)
          setStatus('מחובר לשרת — ממתין לטאבלט בבית…')
          return
        }

        if (msg.type === 'disconnected') {
          setStatus('החיבור לשרת נקטע — מתחבר מחדש…')
          return
        }

        if (msg.type === 'peer-joined' && msg.role === 'device') {
          devicePeerRef.current = msg.peerId
          setDeviceOnline(true)
          setStatus('הטאבלט נמצא — פותח שידור וידאו…')
          // Ask device for a fresh offer in case it didn't see us join yet
          signaling?.send({ type: 'cmd', command: { action: 'request-offer' }, to: msg.peerId })
          return
        }

        if (msg.type === 'peer-left') {
          // Only mark offline if the actual tablet peer left (NOT another phone viewer!)
          if (msg.peerId === devicePeerRef.current || msg.role === 'device') {
            devicePeerRef.current = null
            setDeviceOnline(false)
            setStreamReady(false)
            setStatus('הטאבלט התנתק — ממתין שיתחבר מחדש…')
            sessionRef.current?.close()
            sessionRef.current = null
          }
          return
        }

        if (msg.type === 'offer' && msg.from && msg.sdp) {
          devicePeerRef.current = msg.from
          setDeviceOnline(true)

          // Create fresh PeerSession if none or closed
          let session = sessionRef.current
          if (!session || session.pc.signalingState === 'closed' || session.pc.connectionState === 'failed') {
            session?.close()
            silentAudioRef.current?.cleanup()
            silentAudioRef.current = createSilentAudioTrack()

            session = new PeerSession(iceServersRef.current, {
              onIceCandidate: (candidate) => {
                signaling?.send({ type: 'ice', candidate, to: msg.from })
              },
              onRemoteStream: (remote) => {
                void attachVideoStream(remote)
              },
              onIceStateChange: (iceState) => {
                if (!mounted) return
                if (disconnectTimer) {
                  window.clearTimeout(disconnectTimer)
                  disconnectTimer = null
                }
                if (iceState === 'connected' || iceState === 'completed') {
                  setStatus('מחובר בלייב 🐾')
                } else if (iceState === 'disconnected') {
                  setStatus('חיבור חלש — מנסה לשחזר…')
                  disconnectTimer = window.setTimeout(() => {
                    if (devicePeerRef.current) {
                      signaling?.send({
                        type: 'cmd',
                        command: { action: 'request-offer' },
                        to: devicePeerRef.current
                      })
                    }
                  }, 4000)
                } else if (iceState === 'failed') {
                  setStatus('השידור נקטע — מתחבר מחדש…')
                  if (devicePeerRef.current) {
                    signaling?.send({
                      type: 'cmd',
                      command: { action: 'request-offer' },
                      to: devicePeerRef.current
                    })
                  }
                }
              }
            })
            sessionRef.current = session
          }

          const answer = await session.acceptOfferAndCreateAnswer(
            msg.sdp,
            silentAudioRef.current?.track || null
          )
          signaling?.send({ type: 'answer', sdp: answer, to: msg.from })
          return
        }

        // Handle answer if fallback renegotiation was used during talk-back
        if (msg.type === 'answer' && msg.from && msg.sdp) {
          const session = sessionRef.current
          if (session) await session.acceptAnswer(msg.sdp)
          return
        }

        if (msg.type === 'ice' && msg.from && msg.candidate) {
          const session = sessionRef.current
          if (session) await session.addIceCandidate(msg.candidate)
          return
        }

        if (msg.type === 'telemetry') {
          setTelemetry(msg.data)
          return
        }

        if (msg.type === 'alert-history') {
          setAlerts(msg.alerts)
          return
        }

        if (msg.type === 'alert') {
          const entry: DogAlert = {
            id: msg.id || Date.now(),
            kind: msg.kind,
            message: msg.message,
            level: msg.level,
            timestamp: msg.timestamp || Date.now(),
            snapshot: msg.snapshot
          }
          setAlerts((prev) => [entry, ...prev].slice(0, 40))
          if (!alertsMutedRef.current) {
            playAlertChime()
            showBrowserNotification('Esmeh — התראה מהכלבה 🐾', entry.message)
          }
          return
        }

        if (msg.type === 'clear-alerts') {
          setAlerts([])
        }
      })

      await signaling.connect()
    }

    void start()

    return () => {
      mounted = false
      if (disconnectTimer) window.clearTimeout(disconnectTimer)
      signaling?.close()
      sessionRef.current?.close()
      silentAudioRef.current?.cleanup()
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop())
      }
    }
  }, [room, pin, attachVideoStream])

  const enableAudioFromTap = () => {
    const video = videoRef.current
    if (!video) return
    video.muted = false
    video.play().catch(() => {})
    setMuted(false)
    setNeedsAudioTap(false)
  }

  const toggleMute = () => {
    const video = videoRef.current
    if (!video) return
    const next = !muted
    video.muted = next
    if (!next) video.play().catch(() => {})
    setMuted(next)
    setNeedsAudioTap(false)
  }

  const startTalk = async () => {
    if (talkingRef.current) return
    setTalkError(null)
    const session = sessionRef.current
    const sig = signalingRef.current
    const target = devicePeerRef.current
    if (!session || !sig || !target) {
      setTalkError('הטאבלט עדיין לא מחובר לשידור')
      return
    }

    talkingRef.current = true
    setTalking(true)

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })

      // If user released button while permission dialog was open
      if (!talkingRef.current) {
        micStream.getTracks().forEach((t) => t.stop())
        return
      }

      micStreamRef.current = micStream
      const micTrack = micStream.getAudioTracks()[0]
      if (!micTrack) throw new Error('לא נמצא מיקרופון')

      const audioSender = session.getAudioSender()
      if (audioSender) {
        // 0ms latency! Zero SDP renegotiation needed!
        await audioSender.replaceTrack(micTrack)
      } else {
        // Fallback renegotiation if browser didn't have a sendrecv audio sender
        session.pc.addTrack(micTrack, micStream)
        const offer = await session.createOffer(false)
        sig.send({ type: 'offer', sdp: offer, to: target })
      }

      sig.send({ type: 'talk-state', active: true, to: target })
    } catch (err) {
      talkingRef.current = false
      setTalking(false)
      setHandsFree(false)
      setTalkError(`לא ניתן להפעיל מיקרופון: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const stopTalk = useCallback(() => {
    if (!talkingRef.current) return
    talkingRef.current = false
    setTalking(false)

    const session = sessionRef.current
    const sig = signalingRef.current
    const target = devicePeerRef.current

    const audioSender = session?.getAudioSender()
    if (audioSender) {
      const fallbackTrack = silentAudioRef.current?.track || null
      audioSender.replaceTrack(fallbackTrack).catch(() => {})
    }

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop())
      micStreamRef.current = null
    }

    if (sig && target) {
      sig.send({ type: 'talk-state', active: false, to: target })
    }
  }, [])

  const toggleHandsFree = async () => {
    if (handsFree) {
      setHandsFree(false)
      stopTalk()
    } else {
      setHandsFree(true)
      await startTalk()
    }
  }

  const takeSnapshot = () => {
    const v = videoRef.current
    if (!v || v.videoWidth === 0) return
    try {
      const canvas = document.createElement('canvas')
      canvas.width = v.videoWidth
      canvas.height = v.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(v, 0, 0)
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9)
      const a = document.createElement('a')
      a.href = dataUrl
      a.download = `esmeh-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`
      a.click()
    } catch {
      // ignore
    }
  }

  const saveCustomTurn = () => {
    saveSettings({
      customTurn: turnUrl.trim()
        ? { url: turnUrl.trim(), username: turnUser.trim(), credential: turnPass.trim() }
        : undefined
    })
    window.location.reload()
  }

  const enableBrowserNotifications = async () => {
    await requestNotificationPermission()
  }

  return (
    <div className="page viewer-page">
      <header className="topbar">
        <div className="topbar-right">
          <button className="icon-btn ghost" onClick={() => nav('/?setup=1')} title="מסך ראשי">
            <HomeIcon size={18} />
          </button>
          <div>
            <h2>צפייה בכלבה</h2>
            <span className="subline">חדר: {room}</span>
          </div>
        </div>
        <div className="topbar-left">
          {telemetry.batteryLevel !== undefined && (
            <span className={`pill ${telemetry.batteryLevel <= 20 && !telemetry.charging ? 'pill-warn' : ''}`}>
              {telemetry.charging && <BatteryCharging size={14} />}
              <span>{telemetry.batteryLevel}%</span>
            </span>
          )}
          <span className={`pill ${streamReady ? 'pill-ok' : deviceOnline ? 'pill-warn' : ''}`}>
            <span className={`dot ${streamReady ? 'ok' : ''}`} />
            <span>{streamReady ? 'לייב' : deviceOnline ? 'מתחבר' : 'ממתין'}</span>
          </span>
          <button className="icon-btn" onClick={() => setShowQr(true)} title="שתף חיבור">
            <QrCode size={18} />
          </button>
          <button
            className={`icon-btn ${showSettings ? 'active' : ''}`}
            onClick={() => setShowSettings((s) => !s)}
            title="הגדרות"
          >
            <Settings size={18} />
          </button>
        </div>
      </header>

      <div className="viewer-container">
        <InstallBanner />

        <div className="video-stage">
          <video ref={videoRef} autoPlay playsInline muted={muted} className="video-el" />

          {!streamReady && (
            <div className="video-overlay-center">
              <Radio size={36} className="spin-slow" />
              <strong>{deviceOnline ? 'פותח שידור מהטאבלט…' : 'ממתין שהטאבלט בבית יהיה פעיל'}</strong>
              <p className="muted small">
                {deviceOnline
                  ? 'מתחבר למצלמה ולמיקרופון (אם החיבור מתעכב בסלולר, לחץ רענון)'
                  : `ודא שהאפליקציה פתוחה על הטאבלט בחדר ${room} ולחצת "הפעל מצלמת ניטור"`}
              </p>
              {deviceOnline && (
                <button
                  className="btn btn-secondary"
                  onClick={() => sendCommand({ action: 'request-offer' })}
                >
                  <RefreshCw size={15} />
                  <span>נסה שוב עכשיו</span>
                </button>
              )}
            </div>
          )}

          {streamReady && needsAudioTap && (
            <button className="unmute-overlay-btn" onClick={enableAudioFromTap}>
              <Volume2 size={22} />
              <span>לחץ כאן להפעלת השמע מהבית</span>
            </button>
          )}

          <div className="video-hud-top">
            {transport && (
              <span className="hud-pill">
                <Wifi size={13} />
                <span>{transport === 'cloudflare-do' ? 'Cloudflare' : 'מוצפן'}</span>
              </span>
            )}
            {hasTurn && <span className="hud-pill live">TURN פעיל</span>}
          </div>

          {typeof telemetry.audioLevel === 'number' && streamReady && (
            <div className="audio-meter-wrap" title="רמת רעש בבית">
              <Volume2 size={13} />
              <div className="audio-meter-track">
                <div
                  className={`audio-meter-fill ${telemetry.audioLevel > 60 ? 'high' : ''}`}
                  style={{ width: `${Math.min(100, telemetry.audioLevel)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Ergonomic Talk-Back Section */}
        <div className="talk-panel">
          <button
            type="button"
            className={`talk-main-btn ${talking && !handsFree ? 'talking' : ''}`}
            disabled={!streamReady || handsFree}
            onPointerDown={(e) => {
              e.preventDefault()
              e.currentTarget.setPointerCapture(e.pointerId)
              void startTalk()
            }}
            onPointerUp={(e) => {
              e.preventDefault()
              if (!handsFree) stopTalk()
            }}
            onPointerCancel={() => {
              if (!handsFree) stopTalk()
            }}
          >
            {talking && !handsFree ? <Mic size={26} /> : <Mic size={24} />}
            <div>
              <strong>{talking && !handsFree ? 'משדר לכלבה בלייב…' : 'החזק ודבר לכלבה'}</strong>
              <span>{talking && !handsFree ? 'שחרר לסיום דיבור' : 'לחץ ממושך לשידור לרמקול הטאבלט'}</span>
            </div>
          </button>

          <button
            type="button"
            className={`talk-toggle-btn ${handsFree ? 'talking' : ''}`}
            disabled={!streamReady}
            onClick={() => void toggleHandsFree()}
            title="דיבור רציף בלי להחזיק"
          >
            {handsFree ? <MicOff size={20} /> : <Mic size={20} />}
            <span>{handsFree ? 'עצור דיבור' : 'דיבור רציף'}</span>
          </button>
        </div>

        {talkError && (
          <div className="error-box">
            <AlertTriangle size={16} />
            <span>{talkError}</span>
          </div>
        )}

        {/* Quick Remote Controls */}
        <div className="control-strip">
          <button className={`ctrl-btn ${muted ? 'warn-outline' : ''}`} onClick={toggleMute} disabled={!streamReady}>
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            <span>{muted ? 'מושתק' : 'שמע פעיל'}</span>
          </button>

          <button className="ctrl-btn" onClick={takeSnapshot} disabled={!streamReady}>
            <Camera size={18} />
            <span>צלם תמונה</span>
          </button>

          <button
            className="ctrl-btn"
            onClick={() => sendCommand({ action: 'switch-camera' })}
            disabled={!deviceOnline}
          >
            <SwitchCamera size={18} />
            <span>החלף מצלמה</span>
          </button>

          <button
            className="ctrl-btn"
            onClick={() => sendCommand({ action: 'request-offer' })}
            disabled={!deviceOnline}
          >
            <RefreshCw size={18} />
            <span>רענן שידור</span>
          </button>
        </div>

        {/* Remote Settings Drawer */}
        {showSettings && (
          <div className="card settings-panel">
            <h3>שליטה מרחוק והגדרות</h3>

            <div className="field">
              <label>רגישות התראות מצוקה בטאבלט</label>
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
                    className={(telemetry.sensitivity || 'medium') === val ? 'active' : ''}
                    onClick={() => sendCommand({ action: 'set-sensitivity', sensitivity: val as SensitivityLevel })}
                    disabled={!deviceOnline}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="settings-row-btns">
              <button
                className="btn btn-secondary"
                disabled={!deviceOnline}
                onClick={() =>
                  sendCommand({
                    action: 'set-quality',
                    quality: telemetry.quality === 'low' ? 'hd' : 'low'
                  })
                }
              >
                איכות וידאו: {telemetry.quality === 'low' ? 'חיסכון (360p)' : 'חד (720p)'}
              </button>

              <button
                className="btn btn-secondary"
                disabled={!deviceOnline}
                onClick={() => sendCommand({ action: 'toggle-dim' })}
              >
                <Moon size={15} />
                <span>{telemetry.dimmed ? 'האר מסך טאבלט' : 'החשך מסך טאבלט'}</span>
              </button>
            </div>

            <div className="field">
              <label>התראות בדפדפן וברקע</label>
              <button className="btn btn-secondary full" onClick={() => void enableBrowserNotifications()}>
                <Bell size={15} />
                <span>אפשר התראות בדפדפן</span>
              </button>
              {urlNtfy && (
                <p className="muted small">
                  ערוץ פוש לרקע (ntfy): <strong>{urlNtfy}</strong> — הירשם אליו באפליקציית <strong>ntfy</strong> לקבלת התראות גם כשהטלפון נעול.
                </p>
              )}
            </div>

            <details className="advanced-details">
              <summary>מתקדם: שרת TURN מותאם (במקרה של רשת סלולרית חסומה)</summary>
              <div className="field" style={{ marginTop: 10 }}>
                <input
                  placeholder="turn:your-turn-server:3478"
                  value={turnUrl}
                  onChange={(e) => setTurnUrl(e.target.value)}
                />
                <input
                  placeholder="Username"
                  value={turnUser}
                  onChange={(e) => setTurnUser(e.target.value)}
                />
                <input
                  placeholder="Credential / Password"
                  type="password"
                  value={turnPass}
                  onChange={(e) => setTurnPass(e.target.value)}
                />
                <button className="btn btn-secondary" onClick={saveCustomTurn}>
                  שמור והתחבר מחדש
                </button>
              </div>
            </details>
          </div>
        )}

        {/* Smart Alerts Timeline */}
        <section className="card alerts-card">
          <div className="alerts-header">
            <h3>התראות מצוקה מהבית</h3>
            <button
              className="text-btn"
              onClick={() => setAlertsMuted((m) => !m)}
              title="השתק צליל התראות"
            >
              {alertsMuted ? <BellOff size={15} /> : <Bell size={15} />}
              <span>{alertsMuted ? 'התראות מושתקות' : 'צליל התראה פעיל'}</span>
            </button>
          </div>
          {alerts.length === 0 ? (
            <p className="muted">אין התראות — הכלבה רגועה כרגע 🐾</p>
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
                  {a.snapshot && (
                    <img
                      src={a.snapshot}
                      alt="תמונה מרגע ההתראה"
                      className="alert-thumb clickable"
                      onClick={() => setExpandedSnap(a.snapshot || null)}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        <p className="status-footer">{status}</p>
      </div>

      {showQr && <QrModal room={room} pin={pin} ntfyTopic={urlNtfy} onClose={() => setShowQr(false)} />}

      {expandedSnap && (
        <div className="modal-backdrop" onClick={() => setExpandedSnap(null)}>
          <div className="snap-modal" onClick={(e) => e.stopPropagation()}>
            <img src={expandedSnap} alt="תמונה מוגדלת" />
            <button className="btn btn-secondary full" onClick={() => setExpandedSnap(null)}>
              סגור
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
