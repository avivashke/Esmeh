import { Routes, Route, Navigate } from 'react-router-dom'
import Home from './pages/Home'
import Device from './pages/Device'
import Viewer from './pages/Viewer'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/device" element={<Device />} />
      <Route path="/viewer" element={<Viewer />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
