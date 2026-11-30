import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { OfficialProductLogo } from '../official-product-logo'
import './elevenlabs.css'

const LiveOrb = lazy(() => import('./vendor/elevenlabs-ui/orb').then(({ Orb }) => ({ default: Orb })))
const orbColors: [string, string] = ['#CADCFC', '#A0B9D1']
const motionQuery = '(prefers-reduced-motion: reduce)'
const reducedMotion = () => window.matchMedia(motionQuery).matches
const staticOnServer = () => true
let supportsWebGL: boolean | undefined

function canRenderOrb() {
  if (supportsWebGL !== undefined) return supportsWebGL
  try {
    const context = document.createElement('canvas').getContext('webgl2', { powerPreference: 'low-power' })
    supportsWebGL = !!context
    context?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {
    supportsWebGL = false
  }
  return supportsWebGL
}

function subscribeToMotion(update: () => void) {
  const media = window.matchMedia(motionQuery)
  media.addEventListener('change', update)
  return () => media.removeEventListener('change', update)
}

// An unavailable chunk, texture or graphics context must not take down the catalog.
class OrbBoundary extends Component<{ children: ReactNode; onFailure: () => void }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  componentDidCatch() { this.props.onFailure() }
  render() { return this.state.failed ? null : this.props.children }
}

export function ElevenLabsArtwork({ visible }: { visible: boolean }) {
  const art = useRef<HTMLDivElement>(null)
  const reduced = useSyncExternalStore(subscribeToMotion, reducedMotion, staticOnServer)
  const [phase, setPhase] = useState<'waiting' | 'loading' | 'ready' | 'unavailable' | 'failed'>('waiting')
  const [engaged, setEngaged] = useState(false)
  const onReady = useCallback(() => setPhase('ready'), [])
  const onUnavailable = useCallback(() => setPhase('unavailable'), [])
  const onFailure = useCallback(() => setPhase('failed'), [])
  const active = visible && !reduced

  useEffect(() => {
    if (!active || phase !== 'waiting') return
    // Keep the poster for the first paint and skip GPU setup if the card scrolls past.
    const start = requestAnimationFrame(() => setPhase(canRenderOrb() ? 'loading' : 'failed'))
    return () => cancelAnimationFrame(start)
  }, [active, phase])

  useEffect(() => {
    const card = art.current?.closest('.store-product') ?? art.current
    if (!card) return
    const finePointer = window.matchMedia('(hover:hover) and (pointer:fine)')
    const sync = () => setEngaged(card.matches(':focus-within') || (finePointer.matches && card.matches(':hover')))
    const afterEvent = () => queueMicrotask(() => { if (card.isConnected) sync() })
    const events = ['pointerenter', 'pointerleave', 'focusin', 'focusout'] as const
    for (const event of events) card.addEventListener(event, afterEvent)
    sync()
    return () => { for (const event of events) card.removeEventListener(event, afterEvent) }
  }, [])

  const mount = phase === 'ready' || phase === 'unavailable' || (active && phase === 'loading')
  const fallback = phase === 'unavailable' || phase === 'failed'
  const display = fallback ? 'fallback' : phase === 'ready' && !reduced ? 'live' : 'poster'
  const talking = active && engaged

  return <div ref={art} className="eleven-voice-art" aria-hidden="true">
    <div className="eleven-voice-orb" data-render={display} data-state={talking ? 'talking' : 'idle'}>
      <span className="eleven-orb-poster" />
      {mount && <OrbBoundary onFailure={onFailure}><Suspense fallback={null}>
        <LiveOrb className="eleven-orb-live" colors={orbColors} seed={1000} agentState={talking ? 'talking' : null}
          active={active} onReady={onReady} onUnavailable={onUnavailable} />
      </Suspense></OrbBoundary>}
    </div>
    <OfficialProductLogo productId="elevenlabs" wordmark />
  </div>
}
