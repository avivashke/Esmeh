import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Check, Copy, Share2, X } from 'lucide-react'
import { buildViewerPairingUrl } from '../lib/storage'

interface Props {
  room: string
  pin?: string
  ntfyTopic?: string
  onClose: () => void
}

export default function QrModal({ room, pin, ntfyTopic, onClose }: Props) {
  const [qrDataUrl, setQrDataUrl] = useState('')
  const [copied, setCopied] = useState(false)

  const pairingUrl = buildViewerPairingUrl({ room, pin, ntfyTopic })

  useEffect(() => {
    QRCode.toDataURL(pairingUrl, {
      width: 260,
      margin: 2,
      color: { dark: '#0b1220', light: '#ffffff' }
    })
      .then(setQrDataUrl)
      .catch(() => {})
  }, [pairingUrl])

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(pairingUrl)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // fallback
    }
  }

  const shareLink = async () => {
    const text = `קישור חיבור ישיר למצלמת הכלבה (Esmeh) — חדר ${room}`
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Esmeh — מצלמת הכלבה', text, url: pairingUrl })
        return
      } catch {
        // user cancelled
      }
    }
    const wa = `https://wa.me/?text=${encodeURIComponent(`${text}\n${pairingUrl}`)}`
    window.open(wa, '_blank', 'noopener,noreferrer')
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>חיבור טלפון בקליק (QR)</h3>
          <button className="icon-btn ghost" onClick={onClose} aria-label="סגור">
            <X size={18} />
          </button>
        </div>

        <p className="muted">
          סרוק מהאייפון או מהסמסונג עם המצלמה הרגילה — הטלפון ייכנס ישירות לשידור וישמור את החיבור אוטומטית.
        </p>

        <div className="qr-box">
          {qrDataUrl ? <img src={qrDataUrl} alt="QR Code לחיבור הטלפון" /> : <div className="qr-placeholder">טוען קוד…</div>}
        </div>

        <div className="room-code-pill">
          <span>קוד חדר:</span>
          <strong>{room}</strong>
          {pin && <span className="pill-sub">• PIN מופעל</span>}
        </div>

        <div className="modal-actions">
          <button className="btn btn-accent full" onClick={shareLink}>
            <Share2 size={16} />
            <span>שלח לוואטסאפ / שתף קישור</span>
          </button>
          <button className="btn btn-secondary full" onClick={copyLink}>
            {copied ? <Check size={16} /> : <Copy size={16} />}
            <span>{copied ? 'הקישור הועתק!' : 'העתק קישור ישיר'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
