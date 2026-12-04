import { useState } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import Home from './pages/Home'
import Device from './pages/Device'
import Viewer from './pages/Viewer'
import AccessibilityWidget from './components/AccessibilityWidget'
import { EsmehLegalDoc, LegalComplianceModal, PrivacyConsentBanner } from './components/LegalCompliance'

export default function App() {
  const [legalDoc, setLegalDoc] = useState<EsmehLegalDoc>(null)
  const [a11yOpen, setA11yOpen] = useState(false)

  return (
    <>
      <a href="#main-content" className="skip-link">
        דלג לתוכן הראשי
      </a>

      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/device" element={<Device />} />
        <Route path="/viewer" element={<Viewer />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      <footer className="legal-footer" aria-label="קישורים משפטיים ונגישות">
        <p className="muted small">
          ניטור חיות מחמד בבית פרטי בלבד (חוק האזנת סתר תשל״ט-1979 וחוק הגנת הפרטיות תיקון 13)
        </p>
        <nav aria-label="ניווט משפטי ונגישות" className="legal-footer-links">
          <button type="button" className="inline-link-btn" onClick={() => setA11yOpen(true)}>
            תפריט נגישות
          </button>
          <button type="button" className="inline-link-btn" onClick={() => setLegalDoc('accessibility')}>
            הצהרת נגישות (ת״י 5568)
          </button>
          <button type="button" className="inline-link-btn" onClick={() => setLegalDoc('privacy')}>
            מדיניות פרטיות (תיקון 13)
          </button>
          <button type="button" className="inline-link-btn" onClick={() => setLegalDoc('terms')}>
            תנאי שימוש וגילוי ניטור
          </button>
        </nav>
      </footer>

      <AccessibilityWidget
        externalOpen={a11yOpen}
        onExternalClose={() => setA11yOpen(false)}
        onOpenStatement={() => setLegalDoc('accessibility')}
      />
      <PrivacyConsentBanner onOpenPrivacy={() => setLegalDoc('privacy')} />
      <LegalComplianceModal doc={legalDoc} onClose={() => setLegalDoc(null)} />
    </>
  )
}
