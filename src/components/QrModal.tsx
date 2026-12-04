import { useEffect, useRef, useState } from 'react'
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
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const prevFocusRef = useRef<HTMLElement | null>(null)

  const pairingUrl = buildViewerPairingUrl({ room, pin, ntfyTopic })

  useEffect(() => {
    prevFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    requestAnimationFrame(() => closeBtnRef.current?.focus())

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'Tab' && cardRef.current) {
        const items = Array.from(cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]'))
        if (!items.length) return
        const first = items[0]
        const last = items[items.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (prevFocusRef.current && document.contains(prevFocusRef.current)) {
        prevFocusRef.current.focus()
      }
    }
  }, [onClose])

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
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="qr-modal-title"
      onClick={onClose}
    >
      <div ref={cardRef} className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="qr-modal-title">חיבור טלפון בקליק (QR)</h2>
          <button ref={closeBtnRef} type="button" className="icon-btn ghost" onClick={onClose} aria-label="סגור חלון QR">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <p className="muted">
          סרוק מהאייפון או מהסמסונג עם המצלמה הרגילה — הטלפון ייכנס ישירות לשידור וישמור את החיבור אוטומטית.
        </p>

        <div className="qr-box">
          {qrDataUrl ? <img src={qrDataUrl} alt="קוד QR לחיבור הטלפון" /> : <div className="qr-placeholder">טוען קוד…</div>}
        </div>

        <div className="room-code-pill">
          <span>קוד חדר:</span>
          <strong>{room}</strong>
          {pin && <span className="pill-sub">• PIN מופעל</span>}
        </div>

        <div className="modal-actions">
          <button type="button" className="btn btn-accent full" onClick={shareLink}>
            <Share2 size={16} aria-hidden="true" />
            <span>שלח לוואטסאפ / שתף קישור</span>
          </button>
          <button type="button" className="btn btn-secondary full" onClick={copyLink}>
            {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
            <span>{copied ? 'הקישור הועתק!' : 'העתק קישור ישיר'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
