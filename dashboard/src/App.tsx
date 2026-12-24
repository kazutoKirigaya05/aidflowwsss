import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { AlertsProvider } from './alerts'
import { useSession } from './session'
import { SignIn } from './pages/SignIn'
import { Queue } from './pages/Queue'
import { Review, ReviewNext } from './pages/Review'
import { Teams } from './pages/Teams'
import { Coverage } from './pages/Coverage'
import { Operations } from './pages/Operations'
import { RegisterShelter } from './pages/RegisterShelter'
import { GetHelp } from './pages/GetHelp'

export default function App() {
  const { coordinator, loading } = useSession()
  const location = useLocation()

  if (location.pathname === '/register-shelter') return <RegisterShelter />
  if (location.pathname === '/get-help') return <GetHelp />
  if (loading) return <div className="empty-page">Loading…</div>
  if (!coordinator) return <SignIn />

  return (
    <AlertsProvider>
    <Routes>
      <Route path="/" element={<Navigate to="/queue" replace />} />
      <Route path="/queue" element={<Queue />} />
      <Route path="/review" element={<ReviewNext />} />
      <Route path="/review/:id" element={<Review />} />
      <Route path="/teams" element={<Teams />} />
      <Route path="/coverage" element={<Coverage />} />
      <Route path="/operations" element={<Operations />} />
      <Route path="*" element={<Navigate to="/queue" replace />} />
    </Routes>
    </AlertsProvider>
  )
}
