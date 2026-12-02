import { useState } from 'react'
import { useNavigate } from 'react-router-dom'

const SIGNALING = import.meta.env.VITE_SIGNALING_URL || ''

export default function Home() {
  const [room, setRoom] = useState(() => localStorage.getItem('esmeh-room') || 'home')
  const [mode, setMode] = useState<'device' | 'viewer'>('viewer')
  const nav = useNavigate()

  const go = () => {
    localStorage.setItem('esmeh-room', room)
    if (mode === 'device') nav(`/device?room=${encodeURIComponent(room)}`)
    else nav(`/viewer?room=${encodeURIComponent(room)}`)
  }

  return (
    <div className="home">
      <div className="card">
        <h1>🐾 Esmeh</h1>
        <p className="muted">ניטור מרחוק של הכלבה — מצלמה, מיקרופון ורמקולים</p>

        <label>שם החדר (קוד</label>
        <input value={room} onChange={(e) => setRoom(e.target.value)} placeholder="home" />

        <div className="modes">
          <button className={mode === 'device' ? 'active' : ''} onClick={() => setMode('device')}>
            📱 טאבלט (מצלמה/רמקול)
          </button>
          <button className={mode === 'viewer' ? 'active' : ''} onClick={() => setMode('viewer')}>
            📲 טלפון (צפייה/דיבור)
          </button>
        </div>

        <button className="primary" onClick={go}>היכנס</button>

        <p className="muted small">
          שרת סיגנאלינג: {SIGNALING}
          <br />
          על הטאבלט: פתח Chrome, אפשר גישה למצלמה/מיקרופון, בחר "טאבלט".
          <br />
          על הטלפון: בחר "טלפון" והתחבר לאותו חדר.
        </p>
      </div>
    </div>
  )
}
