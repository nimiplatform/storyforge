import { lazy, Suspense, useEffect, useRef } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router'
import { retiredHomeDestination } from './components/navigation/retired-routes'
import ResumeTracker from './components/home/ResumeTracker'
import NimiWorkspaceBanner from './components/nimi/NimiWorkspaceBanner'
import { useTranslation } from './i18n'
import { useNimiSessionStore } from './lib/nimi/runtime-session'

// Novel-only lazy routes: non-novel product routes (TTRPG, AVG, Comic, Screenplay,
// MotionDrama, AI Town, Character Chat, Open World, Play games, Workshop, Community)
// are intentionally excluded from the Nimi novel-only build graph.
const HomePage = lazy(() => import('./pages/HomePage'))
const LongformLibraryPage = lazy(() => import('./pages/LongformLibraryPage'))
const ShortformPage = lazy(() => import('./pages/ShortformPage'))
const WorkspacePage = lazy(() => import('./pages/WorkspacePage'))
const WorldEnginePage = lazy(() => import('./pages/WorldEnginePage'))
const SettingsRoutePage = lazy(() => import('./pages/SettingsRoutePage'))

const ALLOWED_NOVEL_PREFIXES = ['/', '/home', '/long', '/short', '/workspace', '/world', '/settings']

function RouteFallback() {
  const { t } = useTranslation()
  return (
    <div className="min-h-screen bg-bg-base flex items-center justify-center text-sm text-text-muted" role="status">
      {t('common.loading')}
    </div>
  )
}

function HomeRoute() {
  const [params] = useSearchParams()
  const destination = retiredHomeDestination(params)
  if (destination && ALLOWED_NOVEL_PREFIXES.some(prefix => destination === prefix || destination.startsWith(`${prefix}/`) || destination.startsWith(`${prefix}?`))) {
    return <Navigate replace to={destination} />
  }
  return <HomePage />
}

export default function NimiNovelApp() {
  const workspaceEpoch = useNimiSessionStore(state => state.workspaceEpoch)
  const activeViewKey = useNimiSessionStore(state => state.activeViewKey)
  const location = useLocation()
  const navigate = useNavigate()
  const previousViewKeyRef = useRef<string | null>(activeViewKey)

  useEffect(() => {
    if (previousViewKeyRef.current !== activeViewKey) {
      previousViewKeyRef.current = activeViewKey
      if (
        location.pathname.startsWith('/workspace/')
        || location.pathname.startsWith('/world/')
        || location.pathname.startsWith('/short/')
      ) {
        navigate('/', { replace: true })
      }
    }
  }, [activeViewKey, location.pathname, navigate])

  return (
    <div className="flex flex-col min-h-screen bg-bg-base">
      <NimiWorkspaceBanner />
      <div className="flex-1 min-h-0 flex flex-col">
        <ResumeTracker />
        <Routes key={workspaceEpoch}>
          <Route path="/" element={<Suspense fallback={<RouteFallback />}><HomeRoute /></Suspense>} />
          <Route path="/home/:pageId?" element={<Suspense fallback={<RouteFallback />}><HomePage /></Suspense>} />
          <Route path="/long" element={<Suspense fallback={<RouteFallback />}><LongformLibraryPage /></Suspense>} />
          <Route path="/short/:pageId?" element={<Suspense fallback={<RouteFallback />}><ShortformPage /></Suspense>} />
          <Route path="/workspace/:projectId" element={<Suspense fallback={<RouteFallback />}><WorkspacePage /></Suspense>} />
          <Route path="/world/:pageId?" element={<Suspense fallback={<RouteFallback />}><WorldEnginePage /></Suspense>} />
          <Route path="/settings" element={<Suspense fallback={<RouteFallback />}><SettingsRoutePage /></Suspense>} />
          <Route path="*" element={<Navigate replace to="/" />} />
        </Routes>
      </div>
    </div>
  )
}
