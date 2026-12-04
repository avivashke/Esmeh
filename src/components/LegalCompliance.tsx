import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { clearAllEsmehLocalData } from '../lib/storage'

export type EsmehLegalDoc = 'accessibility' | 'privacy' | 'terms' | null

const CONSENT_KEY = 'esmeh-privacy-consent-v1'

export function PrivacyConsentBanner({ onOpenPrivacy }: { onOpenPrivacy: () => void }) {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return !!localStorage.getItem(CONSENT_KEY)
    } catch {
      return false
    }
  })

  if (dismissed) return null

  const save = (essentialOnly: boolean) => {
    try {
      localStorage.setItem(CONSENT_KEY, JSON.stringify({ essential: true, essentialOnly, updatedAt: '2026-12-04' }))
    } catch {
      // ignore
    }
    setDismissed(true)
  }

  return (
    <aside aria-label="הודעת פרטיות ואחסון מקומי" className="consent-banner">
      <p className="small">
        <strong>שקיפות פרטיות (תיקון 13 וחוק האזנת סתר):</strong> ההגדרות (קוד חדר, PIN, העדפות שמע ונגישות) נשמרות
        מקומית בדפדפן. התראות דחיפה (ntfy) ורענון חירום נשלחים רק בהגדרתך.{' '}
        <button type="button" className="inline-link-btn" onClick={onOpenPrivacy}>
          מדיניות פרטיות
        </button>
      </p>
      <div className="consent-btns">
        <button type="button" className="btn btn-accent" onClick={() => save(false)}>
          אישור
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => save(true)}>
          אחסון חיוני בלבד
        </button>
      </div>
    </aside>
  )
}

export function LegalComplianceModal({ doc, onClose }: { doc: EsmehLegalDoc; onClose: () => void }) {
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const prevFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!doc) return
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
  }, [doc, onClose])

  if (!doc) return null

  const titles: Record<Exclude<EsmehLegalDoc, null>, string> = {
    accessibility: 'הצהרת נגישות · ת״י 5568 (AA)',
    privacy: 'מדיניות פרטיות · תיקון 13 לחוק הגנת הפרטיות',
    terms: 'תנאי שימוש וגילוי הקלטה וניטור בישראל'
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="esmeh-legal-title"
      onClick={onClose}
    >
      <div ref={cardRef} className="modal-card legal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2 id="esmeh-legal-title">{titles[doc]}</h2>
          <button ref={closeBtnRef} type="button" className="icon-btn ghost" onClick={onClose} aria-label="סגור חלון">
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="legal-body">
          {doc === 'accessibility' && (
            <>
              <p>
                אפליקציית <strong>Esmeh</strong> הותאמה לדרישות <strong>התקן הישראלי ת״י 5568 ברמת AA</strong> והנחיות{' '}
                <strong>WCAG 2.1 AA</strong>.
              </p>
              <ul>
                <li>הגדלת תצוגה מלאה (ללא חסימת Pinch-to-Zoom), ניווט מקלדת מלא כולל לחצן דיבור Push-to-Talk והחשכת מסך.</li>
                <li>תפריט נגישות מובנה (קיצור <code>Alt+A</code>), קישור "דלג לתוכן הראשי", תמיכה ב-<code>prefers-reduced-motion</code> ותיאורי ARIA.</li>
                <li>רכז נגישות: <strong>אביב אשכנזי</strong> · <a href="mailto:avivashke95@gmail.com">avivashke95@gmail.com</a> · מענה תוך 5 ימי עסקים · עדכון אחרון: 04.12.2026.</li>
              </ul>
            </>
          )}

          {doc === 'privacy' && (
            <>
              <p>
                בהתאם ל<strong>חוק הגנת הפרטיות, התשמ״א-1981 (כולל תיקון 13, 2025)</strong>:
              </p>
              <ul>
                <li><strong>בעל השליטה והגבלת מידע:</strong> המערכת פועלת בשיטת Peer-to-Peer WebRTC מוצפן (DTLS/SRTP). וידאו ושמע חיים אינם נשמרים בענן.</li>
                <li><strong>יידוע סעיף 11:</strong> הפעלת המצלמה והמיקרופון היא וולונטרית וביוזמתך הבלעדית. תמונות התראת מצוקה (עד 50 תמונות קטנות) נשמרות זמנית ב-Cloudflare Durable Object למשך עד 24 שעות ונמחקות אוטומטית או בלחיצת "נקה".</li>
                <li><strong>ערוצי צד ג׳:</strong> הזנת ערוץ <code>ntfy.sh</code> או שימוש במצב גיבוי MQTT ציבורי שולחת התראות טקסט לשרתים חיצוניים (בהצפנת AES-256-GCM עבור MQTT ובטופיק ייחודי עבור ntfy). מומלץ תמיד להגדיר PIN פרטי.</li>
                <li><strong>זכויות עיון ומחיקה (§§13–14):</strong> באפשרותך למחוק את כל ההגדרות, החדר, ה-PIN והרשאות ה-TURN מהדפדפן מיידית:</li>
              </ul>
              <button
                type="button"
                className="btn btn-secondary full"
                onClick={() => {
                  clearAllEsmehLocalData()
                  onClose()
                  window.location.href = '/?setup=1'
                }}
              >
                מחק את כל הנתונים וההגדרות מהדפדפן
              </button>
            </>
          )}

          {doc === 'terms' && (
            <>
              <p>
                <strong>אזהרת חוק האזנת סתר, התשל״ט-1979 וחוק הגנת הפרטיות:</strong> הפעלת מצלמת ניטור, מיקרופון ורמקול
                דיבור מרחוק מותרת <strong>אך ורק בביתך הפרטי לניטור חיית מחמד</strong> ובידיעתם ובהסכמתם של כל דיירי
                הבית והמבקרים. חל איסור מוחלט לעשות שימוש במערכת לצורך האזנת סתר או תיעוד שיחות של צדדים שלישיים ללא
                סמכות כדין.
              </p>
              <p>
                המערכת מסופקת כמות שהיא (AS-IS) תחת רישיון MIT ואינה תחליף לאמצעי בטיחות או השגחה פיזית. דין חל: דיני
                מדינת ישראל, סמכות שיפוט במחוז תל אביב-יפו.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
