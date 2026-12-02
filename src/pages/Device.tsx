import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { SignalingClient, SignalMsg } from '../lib/signaling'
import { createPeerConnection, addStreamTracks, attachRemoteStream } from '../lib/webrtc'
import { DistressDetector, DistressEvent } from '../lib/audioAnalysis'

const SIGNALING = import.meta.env.VITE_SIGNALING_URL || ''

type Alert = { id: number; kind: string; message: string; time: string }

export default function Device() {
  const [params] = useSearchParams()
  const room = params.get('room') || 'home'
  const videoRef = useRef<HTMLVideoElement>(null)
  const [status, setStatus] = useState('מאתחל…')
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [viewers, setViewers] = useState(0)
  const streamRef = useRef<MediaStream | null>(null)
  const pcsRef = useRef<Map<string, RTCPeerConnection>>(new Map())
  const audioElsRef = useRef<Map<string, HTMLAudioElement>>(new Map())
  const signalingRef = useRef<SignalingClient | null>(null)

  useEffect(() => {
    let signaling: SignalingClient | null = null
    let detector: DistressDetector | null = null
    let mounted = true

    async function start() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: { echoCancellation: true, noiseSuppression: true }
        })
        if (!mounted) return
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        setStatus('מצלמה פעילה')

        detector = new DistressDetector((e: DistressEvent) => {
          const labels: Record<string, string> = { loud: 'רעש חזק', bark: 'נביחה', whine: 'יללה/מצוקה' }
          const alert: Alert = {
            id: Date.now(),
            kind: e.kind,
            message: `${labels[e.kind] || e.kind} (level ${e.level})`,
            time: new Date().toLocaleTimeString('he-IL')
          }
          setAlerts((a) => [alert, ...a].slice(0, 20))
          signaling?.send({ type: 'alert', kind: e.kind, message: alert.message })
          if ('Notification' in window && Notification.permission === 'granted') {
            new Notification('Esmeh — התראה', { body: alert.message })
          }
        })
        detector.attach(stream)

        signaling = new SignalingClient({ url: SIGNALING, room, role: 'device' })
        signalingRef.current = signaling

        signaling.on(async (msg: SignalMsg) => {
          if (msg.type === 'ready') {
            setStatus('מחובר — ממתין לצופים')
            if ('Notification' in window && Notification.permission === 'default') {
              Notification.requestPermission().catch(() => {})
            }
            return
          }
          if (msg.type === 'peer-joined' && msg.role === 'viewer') {
            setViewers((v) => v + 1)
            const peerId = msg.peerId
            const pc = createPeerConnection((c) => {
              signaling!.send({ type: 'ice', candidate: c.toJSON(), to: peerId } as any)
            })
            pcsRef.current.set(peerId, pc)
            if (streamRef.current) addStreamTracks(pc, streamRef.current)

            attachRemoteStream(pc, (remote) => {
              const audio = new Audio()
              audio.srcObject = remote
              audio.autoplay = true
              ;(audio as any).playsInline = true
              audioElsRef.current.set(peerId, audio)
              audio.play().catch(() => {})
            })

            const offer = await pc.createOffer()
            await pc.setLocalDescription(offer)
            signaling!.send({ type: 'offer', sdp: offer, to: peerId } as any)
          }
          if (msg.type === 'peer-left') {
            const pc = pcsRef.current.get(msg.peerId)
            pc?.close()
            pcsRef.current.delete(msg.peerId)
            const a = audioElsRef.current.get(msg.peerId)
            if (a) { a.srcObject = null; audioElsRef.current.delete(msg.peerId) }
            setViewers((v) => Math.max(0, v - 1))
          }
          if (msg.type === 'answer' && msg.from && msg.sdp) {
            const pc = pcsRef.current.get(msg.from)
            if (pc) await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp))
          }
          if (msg.type === 'ice' && msg.from && msg.candidate) {
            const pc = pcsRef.current.get(msg.from)
            if (pc) await pc.addIceCandidate(new RTCIceCandidate(msg.candidate))
          }
          // renegotiation offer from viewer (talk-back)
          if (msg.type === 'offer' && msg.from && msg.sdp) {
            let pc = pcsRef.current.get(msg.from)
            if (!pc) {
              // unknown viewer; create pc
              pc = createPeerConnection((c) => {
                signaling!.send({ type: 'ice', candidate: c.toJSON(), to: msg.from } as any)
              })
              pcsRef.current.set(msg.from, pc)
              if (streamRef.current) addStreamTracks(pc, streamRef.current)
              attachRemoteStream(pc, (remote) => {
                const audio = new Audio()
                audio.srcObject = remote
                audio.autoplay = true
                audioElsRef.current.set(msg.from!, audio)
                audio.play().catch(() => {})
              })
            }
            await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp))
            const answer = await pc.createAnswer()
            await pc.setLocalDescription(answer)
            signaling!.send({ type: 'answer', sdp: answer, to: msg.from } as any)
          }
        })
        signaling.connect()
      } catch (err: any) {
        setStatus('שגיאה: ' + (err?.message || err))
      }
    }

    start()

    return () => {
      mounted = false
      detector?.stop()
      signaling?.close()
      pcsRef.current.forEach((pc) => pc.close())
      pcsRef.current.clear()
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop())
    }
  }, [room])

  return (
    <div className="device-page">
      <header>
        <h2>📷 מצב טאבלט — חדר: {room}</h2>
        <span className="badge">{viewers} צופים</span>
      </header>
      <div className="video-wrap">
        <video ref={videoRef} autoPlay playsInline muted className="video" />
      </div>
      <section className="alerts">
        <h3>התראות</h3>
        {alerts.length === 0 && <p className="muted">אין התראות כרגע</p>}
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
