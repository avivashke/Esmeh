import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Lock, QrCode, RefreshCw, ShieldCheck, Smartphone, Tablet } from 'lucide-react'
import InstallBanner from '../components/InstallBanner'
import QrModal from '../components/QrModal'
import { AppRole, generateRoomCode, loadSettings, saveSettings } from '../lib/storage'

export default function Home() {
  const [params] = useSearchParams()
  const forceSetup = params.get('setup') === '1'
  const nav = useNavigate()

  const initial = loadSettings()
  const [room, setRoom] = useState(initial.room)
  const [pin, setPin] = useState(initial.pin)
  const [role, setRole] = useState<AppRole>(initial.role)
  const [autoEnter, setAutoEnter] = useState(initial.autoEnter)
  const [showQr, setShowQr] = useState(false)
  const [showPin, setShowPin] = useState(Boolean(initial.pin))

  useEffect(() => {
    if (!forceSetup && initial.configured && initial.autoEnter && initial.room) {
      const qs = new URLSearchParams({ room: initial.room })
      if (initial.pin) qs.set('pin', initial.pin)
      nav(`/${initial.role}?${qs.toString()}`, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [forceSetup])

  const enter = (targetRole: AppRole = role, targetRoom: string = room, targetPin: string = pin) => {
    const cleanRoom = targetRoom.trim() || generateRoomCode()
    const cleanPin = targetPin.trim()
    saveSettings({
      room: cleanRoom,
      pin: cleanPin,
      role: targetRole,
      autoEnter,
      configured: true
    })
    const qs = new URLSearchParams({ room: cleanRoom })
    if (cleanPin) qs.set('pin', cleanPin)
    nav(`/${targetRole}?${qs.toString()}`)
  }

  return (
    <div className="page home-page">
      <div className="home-container">
        <div className="brand-header">
          <img src="/pwa-192x192.png" alt="Esmeh" className="brand-logo" />
          <div>
            <h1>Esmeh</h1>
            <p className="muted">ניטור חכם ודיבור בלייב עם הכלבה בבית</p>
          </div>
        </div>

        <InstallBanner />

        {initial.configured && (
          <div className="card quick-card">
            <div className="quick-card-info">
              <span className="eyebrow">חיבור שמור במכשיר</span>
              <strong>
                {initial.role === 'device' ? 'מצב טאבלט (מצלמה)' : 'מצב טלפון (צפייה ודיבור)'} • {initial.room}
              </strong>
            </div>
            <button
              className="btn btn-accent full"
              onClick={() => enter(initial.role, initial.room, initial.pin)}
            >
              <span>התחבר מיד בלחיצה</span>
              <ArrowLeft size={18} />
            </button>
          </div>
        )}

        <div className="card">
          <div className="section-label">1. בחר תפקיד למכשיר הזה</div>
          <div className="role-grid">
            <button
              type="button"
              className={`role-card ${role === 'device' ? 'active' : ''}`}
              onClick={() => setRole('device')}
            >
              <Tablet size={26} />
              <strong>טאבלט בבית</strong>
              <span>מצלמה, מיקרופון, רמקול והתראות מצוקה</span>
            </button>
            <button
              type="button"
              className={`role-card ${role === 'viewer' ? 'active' : ''}`}
              onClick={() => setRole('viewer')}
            >
              <Smartphone size={26} />
              <strong>טלפון שלי</strong>
              <span>אייפון / סמסונג — צפייה, שמע ודיבור בלייב</span>
            </button>
          </div>

          <div className="field">
            <label htmlFor="room-input">2. קוד חדר פרטי (זהה בטאבלט ובטלפונים)</label>
            <div className="input-row">
              <input
                id="room-input"
                value={room}
                onChange={(e) => setRoom(e.target.value)}
                placeholder="ESMEH-1234"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                className="icon-btn"
                title="צור קוד חדר אקראי חדש"
                onClick={() => setRoom(generateRoomCode())}
              >
                <RefreshCw size={17} />
              </button>
            </div>
          </div>

          {showPin ? (
            <div className="field">
              <label htmlFor="pin-input">קוד PIN פרטי (אופציונלי — להצפנה ופרטיות נוספת)</label>
              <input
                id="pin-input"
                type="password"
                inputMode="numeric"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="לדוגמה: 4829"
                autoComplete="off"
              />
            </div>
          ) : (
            <button type="button" className="text-btn" onClick={() => setShowPin(true)}>
              <Lock size={14} />
              <span>הוסף קוד PIN פרטי (אופציונלי)</span>
            </button>
          )}

          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={autoEnter}
              onChange={(e) => setAutoEnter(e.target.checked)}
            />
            <span>התחבר אוטומטית בכל פתיחה של האפליקציה</span>
          </label>

          <button type="button" className="btn btn-accent btn-lg full" onClick={() => enter()}>
            <span>{role === 'device' ? 'המשך להפעלת מצלמת הטאבלט' : 'התחבר לצפייה בכלבה'}</span>
            <ArrowLeft size={18} />
          </button>

          <button type="button" className="btn btn-secondary full" onClick={() => setShowQr(true)}>
            <QrCode size={17} />
            <span>הצג קוד QR / שלח קישור לטלפון</span>
          </button>
        </div>

        <div className="tips-card">
          <div className="tips-title">
            <ShieldCheck size={16} />
            <span>חיבור מהיר ב-2 צעדים</span>
          </div>
          <ol>
            <li>
              <strong>על הטאבלט בבית:</strong> פתח ב-Chrome, בחר ״טאבלט בבית״ והפעל מצלמה. חבר למטען והשאר פתוח (אפשר להפעיל ״מסך כהה״).
            </li>
            <li>
              <strong>על האייפון והסמסונג:</strong> סרוק את קוד ה-QR מהטאבלט (או שלח לעצמך קישור בוואטסאפ) — החיבור יישמר אוטומטית לפעמים הבאות!
            </li>
          </ol>
        </div>
      </div>

      {showQr && (
        <QrModal
          room={room.trim() || initial.room}
          pin={pin.trim()}
          ntfyTopic={initial.ntfyTopic}
          onClose={() => setShowQr(false)}
        />
      )}
    </div>
  )
}
