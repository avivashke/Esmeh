import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { SignalingClient, SignalMsg } from '../lib/signaling'
import { createPeerConnection, attachRemoteStream } from '../lib/webrtc'

const SIGNALING = import.meta.env.VITE_SIGNALING_URL || ''

type Alert = { id: number; kind: string; message: string; time: string }

export default function Viewer() {
  const [params] = useSearchParams()
  const room = params.get('room') || 'home'
  const videoRef = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState('מתחבר…')
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [talking, setTalking] = useState(false)
  const [connected, setConnected] = useState(false)
  const pcRef = useRef<RTCPeerConnection | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const signalingRef = useRef<SignalingClient | null>(null)
  const devicePeerRef = useRef<string | null>(null)

  useEffect(() => {
    let signaling: SignalingClient | null = null

    async function start() {
      try {
        signaling = new SignalingClient({ url: SIGNALING, room, role: 'viewer' })
        signalingRef.current = signaling

        signaling.on(async (msg: SignalMsg) => {
          if (msg.type === 'ready') {
            setStatus('מחובר לשרת — ממתין לטאבלט')
            return
          }
          if (msg.type === 'peer-joined' && msg.role === 'device') {
            devicePeerRef.current = msg.peerId
            setStatus('הטאבלט מחובר — ממתין לשידור')
            return
          }
          if (msg.type === 'offer' && msg.from && msg.sdp) {
            devicePeerRef.current = msg.from
            const pc = createPeerConnection((c) => {
              signaling!.send({ type: 'ice', candidate: c.toJSON(), to: msg.from } as any)
            })
            pcRef.current = pc

            attachRemoteStream(pc, (remote) => {
              if (videoRef.current) {
                videoRef.current.srcObject = remote
                videoRef.current.play().catch(() => {})
              }
              setConnected(true)
              setStatus('משודר')
            })

            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp))
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            signaling!.send({ type: 'answer', sdp: answer, to: msg.from } as any)
          }
          if (msg.type === 'ice' && msg.from && msg.candidate) {
            const pc = pcRef.current
            if (pc) await pc.addIceCandidate(new RTCIceCandidate(msg.candidate))
          }
          if (msg.type === 'peer-left') {
            setConnected(false)
            setStatus('הטאבלט התנתק')
          }
          if (msg.type === 'alert') {
            const alert: Alert = {
              id: Date.now(),
              kind: msg.kind,
              message: msg.message,
              time: new Date().toLocaleTimeString('he-IL')
            }
            setAlerts((a) => [alert, ...a].slice(0, 20))
            if ('Notification' in window && Notification.permission === 'granted') {
              new Notification('Esmeh — התראה מהכלבה', { body: msg.message })
            } else if ('Notification' in window && Notification.permission === 'default') {
              Notification.requestPermission().catch(() => {})
            }
          }
        })

        signaling.connect()
      } catch (err: any) {
        setStatus('שגיאה: ' + (err?.message || err))
      }
    }

    start()

    return () => {
      signaling?.close()
      pcRef.current?.close()
      if (micStreamRef.current) micStreamRef.current.getTracks().forEach((t) => t.stop())
    }
  }, [room])

  async function startTalk() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      micStreamRef.current = stream
      const pc = pcRef.current
      const sig = signalingRef.current
      const target = devicePeerRef.current
      if (pc && sig) {
        stream.getTracks().forEach((t) => {
          pc.addTrack(t, stream)
        })
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        sig.send({ type: 'offer', sdp: offer, to: target } as any)
      }
      setTalking(true)
    } catch (err: any) {
      setStatus('לא ניתן לגשת למיקרופון: ' + (err?.message || err))
    }
  }

  function stopTalk() {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop())
      micStreamRef.current = null
    }
    const pc = pcRef.current
    if (pc) {
      pc.getSenders().forEach((s) => {
        if (s.track?.kind === 'audio') pc.removeTrack(s)
      })
    }
    setTalking(false)
  }

  return (
    <div className="viewer-page">
      <header>
        <h2>📲 צפייה — חדר: {room}</h2>
        <span className={`badge ${connected ? 'ok' : ''}`}>{connected ? 'מחובר' : 'לא מחובר'}</span>
      </header>
      <div className="video-wrap">
        <video ref={videoRef} autoPlay playsInline className="video" />
      </div>
      <div className="talk">
        <button
          className={`talk-btn ${talking ? 'active' : ''}`}
          onMouseDown={startTalk}
          onMouseUp={stopTalk}
          onTouchStart={(e) => { e.preventDefault(); startTalk() }}
          onTouchEnd={(e) => { e.preventDefault(); stopTalk() }}
        >
          {talking ? '🎤 משדר… (שחרר לעצירה)' : '🎤 לחץ ודבר'}
        </button>
      </div>
      <section className="alerts">
        <h3>התראות מהכלבה</h3>
        {alerts.length === 0 && <p className="muted">אין התראות</p>}
        <ul>
          {alerts.map((a) => (
            <li key={a.id}>
              <span className="time">{a.time}</span> {a.message}
            </li>
          ))}
        </ul>
      </section>
      <p className="status">{status}</p>
    </div>
  )
}
