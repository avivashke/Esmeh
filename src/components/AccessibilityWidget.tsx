import { useEffect, useRef, useState } from 'react'
import { Accessibility, RotateCcw, X } from 'lucide-react'

interface A11yPrefs {
  fontScale: number
  highContrast: boolean
  grayscale: boolean
  highlightLinks: boolean
  readableFont: boolean
  reducedMotion: boolean
  largeCursor: boolean
}

const STORAGE_KEY = 'esmeh_a11y_prefs_v1'
const DEFAULT_PREFS: A11yPrefs = {
  fontScale: 100,
  highContrast: false,
  grayscale: false,
  highlightLinks: false,
  readableFont: false,
  reducedMotion: false,
  largeCursor: false
}

function loadPrefs(): A11yPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return raw ? { ...DEFAULT_PREFS, ...JSON.parse(raw) } : { ...DEFAULT_PREFS }
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

function applyPrefs(p: A11yPrefs) {
  const root = document.documentElement
  root.style.fontSize = `${Math.round((p.fontScale / 100) * 16)}px`
  root.dataset.a11yContrast = p.highContrast ? 'high' : 'normal'
  root.dataset.a11yGrayscale = p.grayscale ? 'true' : 'false'
  root.dataset.a11yLinks = p.highlightLinks ? 'true' : 'false'
  root.dataset.a11yReadable = p.readableFont ? 'true' : 'false'
  root.dataset.a11yReducedMotion = p.reducedMotion ? 'true' : 'false'
  root.dataset.a11yCursor = p.largeCursor ? 'large' : 'normal'
}

export default function AccessibilityWidget({
  onOpenStatement,
  externalOpen,
  onExternalClose
}: {
  onOpenStatement: () => void
  externalOpen?: boolean
  onExternalClose?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [prefs, setPrefs] = useState<A11yPrefs>(() => loadPrefs())
  const fabRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)

  const isOpen = open || !!externalOpen

  useEffect(() => {
    applyPrefs(prefs)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
    } catch {
      // ignore
    }
  }, [prefs])

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (e.altKey && (e.key === 'a' || e.key === 'A' || e.key === 'ש')) {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onGlobalKey)
    return () => window.removeEventListener('keydown', onGlobalKey)
  }, [])

  const close = () => {
    setOpen(false)
    onExternalClose?.()
    requestAnimationFrame(() => fabRef.current?.focus())
  }

  useEffect(() => {
    if (!isOpen) return
    requestAnimationFrame(() => closeBtnRef.current?.focus())
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      } else if (e.key === 'Tab' && panelRef.current) {
        const items = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]')
        )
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
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen])

  const toggle = (key: keyof Omit<A11yPrefs, 'fontScale'>) =>
    setPrefs((prev) => ({ ...prev, [key]: !prev[key] }))

  return (
    <>
      <button
        ref={fabRef}
        type="button"
        onClick={() => setOpen(true)}
        aria-label="פתח תפריט נגישות (Alt+A)"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        className="a11y-fab"
      >
        <Accessibility size={16} aria-hidden="true" />
        <span>נגישות</span>
      </button>

      {isOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="esmeh-a11y-title"
          onClick={close}
        >
          <div ref={panelRef} className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h2 id="esmeh-a11y-title">תפריט נגישות · Esmeh</h2>
                <p className="muted small">ת״י 5568 ברמת AA · קיצור: Alt + A</p>
              </div>
              <button
                ref={closeBtnRef}
                type="button"
                className="icon-btn ghost"
                onClick={close}
                aria-label="סגור תפריט נגישות"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <div className="a11y-font-row">
              <span>גודל גופן ({prefs.fontScale}%)</span>
              <div className="a11y-font-btns">
                <button type="button" className="btn btn-secondary" aria-label="הקטן גופן" onClick={() => setPrefs((p) => ({ ...p, fontScale: Math.max(90, p.fontScale - 10) }))}>א-</button>
                <button type="button" className="btn btn-secondary" aria-label="אפס גודל גופן" onClick={() => setPrefs((p) => ({ ...p, fontScale: 100 }))}>100%</button>
                <button type="button" className="btn btn-secondary" aria-label="הגדל גופן" onClick={() => setPrefs((p) => ({ ...p, fontScale: Math.min(140, p.fontScale + 10) }))}>א+</button>
              </div>
            </div>

            <div className="a11y-grid">
              {(
                [
                  ['highContrast', 'ניגודיות גבוהה'],
                  ['grayscale', 'גווני אפור'],
                  ['highlightLinks', 'הדגשת קישורים וכותרות'],
                  ['readableFont', 'גופן קריא'],
                  ['reducedMotion', 'עצירת הנפשות'],
                  ['largeCursor', 'סמן מוגדל']
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={prefs[key]}
                  className={`a11y-tile ${prefs[key] ? 'active' : ''}`}
                  onClick={() => toggle(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="modal-actions" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-accent full"
                onClick={() => {
                  close()
                  onOpenStatement()
                }}
              >
                הצהרת נגישות (ת״י 5568)
              </button>
              <button
                type="button"
                className="btn btn-secondary full"
                onClick={() => setPrefs({ ...DEFAULT_PREFS })}
              >
                <RotateCcw size={15} aria-hidden="true" />
                <span>איפוס הגדרות נגישות</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
