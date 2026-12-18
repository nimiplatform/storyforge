import { lazy, Suspense, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { getLang, useTranslation } from '../../i18n'
import { exampleTranslatorV1, exampleFailureTextV1, type ExampleMessageKey } from '../../i18n/examples'
import { shortNovelTranslatorV1 } from '../../i18n/short-novel'
import { isNimiMode } from '../../lib/nimi/mode'
import originals from './originals.json'
import './examples.css'

const Stories = lazy(() => import('../short-novel/ShortNovelShowcase'))
const Sources = lazy(() => import('./SourceExamples'))
const Scripts = typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ ? null : lazy(() => import('../screenplay/ScreenplayShowcase'))
const Comics = typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ ? null : lazy(() => import('../comic/ComicShowcase'))
const Motion = typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ ? null : lazy(() => import('../motion-drama/MotionDramaShowcase'))
const Town = typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ ? null : lazy(() => import('../community/CommunityPrototypeGallery'))
const Ttrpg = typeof __STORYFORGE_NIMI_MODE__ !== 'undefined' && __STORYFORGE_NIMI_MODE__ ? null : lazy(() => import('../../pages/TtrpgCommunityPage'))

export type ExampleKind = 'long' | 'short' | 'script' | 'comic' | 'motion' | 'avg' | 'ttrpg' | 'town'
const ALL_CATEGORY_KEYS: [ExampleKind, ExampleMessageKey, ExampleMessageKey][] = [
  ['short', 'shortTitle', 'shortHelp'], ['script', 'scriptTitle', 'scriptHelp'],
  ['comic', 'comicTitle', 'comicHelp'], ['motion', 'motionTitle', 'motionHelp'],
  ['avg', 'avgCategory', 'avgHelp'], ['ttrpg', 'ttrpgTitle', 'ttrpgHelp'],
  ['town', 'townTitle', 'townHelp'], ['long', 'longTitle', 'longHelp'],
]
const NOVEL_CATEGORY_KEYS: [ExampleKind, ExampleMessageKey, ExampleMessageKey][] = [
  ['short', 'shortTitle', 'shortHelp'],
  ['long', 'longTitle', 'longHelp'],
]

function activeCategoryKeys() {
  return isNimiMode() ? NOVEL_CATEGORY_KEYS : ALL_CATEGORY_KEYS
}

export function ExampleShelf() {
  const { lang } = useTranslation(), t = exampleTranslatorV1(lang)
  const categories = activeCategoryKeys()
  return <section className="lf-paper example-shelf" aria-label={t('shelfAria')}>
    <div className="example-heading"><div><small>{t('collection')}</small><h3>{t('shelfTitle')}</h3><p>{t('shelfDescription')}</p></div><Link className="lf-action" to="/home/examples">{t('browse')}</Link></div>
    <div className="example-grid">{categories.map(([id, title, description]) => <Link className="example-tile" key={id} to={`/home/examples?type=${id}`}><small>{t('builtIn')}</small><h4>{t(title)}{id !== 'long' && ` · ${originals.titles[id]}`}</h4><p>{t(description)}</p><span>{t('open')}</span></Link>)}</div>
  </section>
}

export default function ExampleLibrary({ kind = 'short', showNavigation = false }: { kind?: ExampleKind; showNavigation?: boolean }) {
  const { lang } = useTranslation(), t = exampleTranslatorV1(lang)
  const navigate = useNavigate()
  const [copying, setCopying] = useState(false)
  const [error, setError] = useState<unknown>('')
  const errorText = exampleFailureTextV1(lang, error)
  const nimiMode = isNimiMode()
  const categories = activeCategoryKeys()
  const effectiveKind: ExampleKind = nimiMode && kind !== 'long' && kind !== 'short' ? 'short' : kind
  const copyStory = async (story: { title: string; source: string; promise: string }) => {
    if (copying) return
    const locale = getLang(), copyText = shortNovelTranslatorV1(locale)
    setCopying(true); setError('')
    try {
      const { flushPendingEditsV1 } = await import('../../lib/authoring/pending-edit-coordinator')
      await flushPendingEditsV1()
      const { createWorkspace } = await import('../../lib/workspace/create-workspace')
      const result = await createWorkspace({ name: copyText('sampleCopyName', { p0: story.title }), genres: [], description: story.promise, targetWordCount: 6000, status: 'drafting' }, { locale, kind: 'novel', novelProfile: 'short', preferredChapterCount: 3, initialChapterContent: story.source })
      const { useProjectStore } = await import('../../stores/project')
      await useProjectStore.getState().loadProjects()
      navigate(`/short/editor?project=${result.project.id}`)
    } catch (cause) { setError(cause) }
    finally { setCopying(false) }
  }
  return <section className="example-library" aria-label={t('aria')}>
    <header className="example-heading"><div>{!showNavigation && <h3>{t('works')}</h3>}<p>{t('help')}</p></div></header>
    {showNavigation && <nav className="example-tabs" aria-label={t('categories')}>{categories.map(([id, title]) => <Link key={id} aria-current={effectiveKind === id ? 'page' : undefined} to={`/home/examples?type=${id}`}>{t(title).split(' · ')[0]}</Link>)}</nav>}
    {errorText && <p role="alert">{errorText}</p>}
    <Suspense fallback={<p role="status">{t('loading')}</p>}>
      {effectiveKind === 'long' ? <Sources />
        : effectiveKind === 'short' ? <Stories copyError={errorText} copying={copying} onCopy={story => void copyStory(story)} />
        : effectiveKind === 'script' && Scripts ? <Scripts />
        : effectiveKind === 'comic' && Comics ? <Comics />
        : effectiveKind === 'motion' && Motion ? <><p>{t('motionNotice')}</p><Motion /></>
        : effectiveKind === 'town' && Town ? <Town productType="ai-town" onImported={release => navigate(`/town/play?project=${release.projectId}&work=${release.workId}`)} />
        : effectiveKind === 'ttrpg' && Ttrpg ? <Ttrpg embedded />
        : <Stories copyError={errorText} copying={copying} onCopy={story => void copyStory(story)} />}
    </Suspense>
  </section>
}
