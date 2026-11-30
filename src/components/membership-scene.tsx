import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { useEffect, useId, useRef, useState } from 'react'
import { EMAIL_PRODUCTS } from '../../shared/email-products'
import { DuoAnimation } from './duo-animation'
import '@/styles/membership-products.css'

export function DuoMark() {
  return <img src="/brands/duolingo-duo-home.svg" alt="" aria-hidden="true" className="duo-art" />
}

export function GeminiMark() {
  const id = useId().replaceAll(':', '')
  return <svg viewBox="0 0 160 160" aria-hidden="true" className="gemini-art">
    <defs><linearGradient id={id} x1="0" y1="1" x2="1" y2="0">
      <stop stopColor="#4888ee" /><stop offset=".5" stopColor="#7e78ee" /><stop offset="1" stopColor="#dd85aa" />
    </linearGradient></defs>
    <path fill={`url(#${id})`} d="M80 5C91 48 112 69 155 80C112 91 91 112 80 155C69 112 48 91 5 80C48 69 69 48 80 5Z" />
  </svg>
}

export type MembershipSceneId = 'gemini' | 'duolingo' | 'elevenlabs' | 'muse' | 'notion' | 'devin'

const waveform = [5, 10, 7, 22, 38, 23, 43, 71, 88, 62, 39, 53, 27, 16, 30, 54, 39, 23, 12, 10, 18, 31, 24, 53, 81, 64, 94, 70, 47, 62, 41, 26, 34, 16, 9, 5]
const currentProducts = Object.values(EMAIL_PRODUCTS).filter(product => !('legacy' in product))

function SceneDuration({ productId }: { productId: MembershipSceneId }) {
  const { t } = useStorefrontI18n()
  const duration = currentProducts.find(product => product.productId === productId)?.duration
  if (!duration) return null

  const translated = t(duration)
  const parts = /^(\d+)\s*(.+)$/.exec(translated)
  if (!parts) return <span className="membership-duration duration-text">{translated}</span>

  const caption = productId === 'gemini' && duration.endsWith('个月') ? t('个月，探索更多') : parts[2]
  return <span className="membership-duration">{parts[1]}<span>{caption}</span></span>
}

function SceneArtwork({ productId, visible }: { productId: MembershipSceneId; visible: boolean }) {
  const { t } = useStorefrontI18n()
  switch (productId) {
    case 'duolingo':
      return <>
        <span className="duo-word word-hello">Hello!</span><span className="duo-word word-bonjour">Bonjour</span>
        <DuoAnimation visible={visible} /><span className="membership-duration">365<span>{t('天，继续学习')}</span></span>
      </>
    case 'gemini':
      return <>
        <div className="gemini-orbit orbit-outer" /><div className="gemini-orbit orbit-inner" />
        <div className="gemini-star"><GeminiMark /></div>
        <span className="gemini-spark spark-one">✦</span><span className="gemini-spark spark-two">✦</span>
      </>
    case 'elevenlabs':
      return <>
        <div className="voice-wave">{waveform.map((height, i) => <i key={i} style={{ height: `${height}%` }} />)}</div>
        <div className="voice-core"><span className="voice-mark" /></div>
      </>
    case 'notion':
      return <>
        <span className="notion-sheet sheet-under" />
        <div className="notion-sheet sheet-top">
          <div className="notion-sheet-head"><span className="notion-sheet-logo" /><span className="notion-sheet-heading" /></div>
          <div className="notion-sheet-lines"><i /><i /><i /></div>
        </div>
      </>
    case 'devin':
      return <div className="devin-terminal">
        <div className="devin-dots"><i /><i /><i /></div>
        <div className="devin-prompt"><i /><b /></div>
        <div className="devin-code"><span /><span /><span /></div>
      </div>
    case 'muse':
      return <>
        <span className="muse-ribbon ribbon-back" /><span className="muse-ribbon ribbon-front" />
        <div className="muse-core"><img src="/brands/muse.svg" alt="" width={72} height={72} /></div>
      </>
  }
}

export function MembershipScene({ productId }: { productId: MembershipSceneId }) {
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { threshold: .1 })
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [])

  return <div ref={ref} className={`membership-scene scene-${productId}`} data-paused={!visible}>
    <div className="membership-visual" aria-hidden="true">
      <SceneArtwork productId={productId} visible={visible} />
      {productId !== 'duolingo' && <SceneDuration productId={productId} />}
    </div>
  </div>
}
