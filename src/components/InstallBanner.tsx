import { useState } from 'react'
import { Download, Share, Smartphone, X } from 'lucide-react'
import { usePwaInstall } from '../lib/pwa'

export default function InstallBanner() {
  const { canPromptInstall, isInstalled, isIos, promptInstall } = usePwaInstall()
  const [dismissed, setDismissed] = useState(false)

  if (isInstalled || dismissed) return null

  return (
    <div className="install-banner">
      <div className="install-banner-top">
        <div className="install-banner-title">
          <Smartphone size={18} />
          <span>התקנה כאפליקציה במכשיר</span>
        </div>
        <button className="icon-btn ghost" onClick={() => setDismissed(true)} aria-label="סגור">
          <X size={16} />
        </button>
      </div>

      {canPromptInstall ? (
        <div className="install-banner-body">
          <p>התקן את Esmeh על מסך הבית לגישה מהירה ומסך מלא (מומלץ לטאבלט ולסמסונג).</p>
          <button className="btn btn-accent full" onClick={() => void promptInstall()}>
            <Download size={16} />
            <span>התקן אפליקציה בלחיצה</span>
          </button>
        </div>
      ) : isIos ? (
        <div className="install-banner-body">
          <p>
            באייפון (Safari): לחץ על כפתור השיתוף{' '}
            <span className="inline-chip">
              <Share size={13} /> שיתוף
            </span>{' '}
            למטה ← בחר <strong>״הוסף למסך הבית״</strong>.
          </p>
        </div>
      ) : (
        <div className="install-banner-body">
          <p>
            ב-Chrome (טאבלט / סמסונג): לחץ על תפריט <strong>⋮</strong> למעלה ← בחר{' '}
            <strong>״התקן אפליקציה״</strong> או <strong>״הוסף למסך הבית״</strong>.
          </p>
        </div>
      )}
    </div>
  )
}
