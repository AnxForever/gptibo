import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { useEffect, useId, useRef, useState } from 'react'
import { EMAIL_PRODUCTS } from '../../shared/email-products'
import { DevinArtwork } from './catalog-art/devin'
import { AdobeArtwork } from './catalog-art/adobe'
import { ElevenLabsArtwork } from './catalog-art/elevenlabs'
import { MuseArtwork } from './catalog-art/muse'
import { NotionArtwork } from './catalog-art/notion'
import { DuoAnimation } from './duo-animation'
import type { LogoProductId } from './official-product-logo'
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

type AnimatedSceneId = 'gemini' | 'duolingo'
export type MembershipSceneId = AnimatedSceneId | LogoProductId | 'adobe'
const artwork = { devin: DevinArtwork, adobe: AdobeArtwork, elevenlabs: ElevenLabsArtwork, muse: MuseArtwork, notion: NotionArtwork }
const geminiDuration = Object.values(EMAIL_PRODUCTS).find(product => product.productId === 'gemini' && !('legacy' in product))?.duration

function GeminiDuration() {
  const { t } = useStorefrontI18n()
  if (!geminiDuration) return null
  const translated = t(geminiDuration)
  const parts = /^(\d+)\s*(.+)$/.exec(translated)
  if (!parts) return <span className="membership-duration">{translated}</span>
  const caption = geminiDuration.endsWith('个月') ? t('个月，探索更多') : parts[2]
  return <span className="membership-duration">{parts[1]}<span>{caption}</span></span>
}

export function MembershipScene({ productId }: { productId: MembershipSceneId }) {
  const { t } = useStorefrontI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let inView = false
    const update = () => setVisible(inView && !document.hidden)
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.intersectionRatio >= .1
      update()
    }, { threshold: .1 })
    observer.observe(element)
    document.addEventListener('visibilitychange', update)
    return () => {
      observer.disconnect()
      document.removeEventListener('visibilitychange', update)
    }
  }, [])

  if (productId !== 'gemini' && productId !== 'duolingo') {
    const Artwork = artwork[productId]
    return <div ref={ref} className="membership-artwork" data-product-art={productId} data-paused={!visible} aria-hidden="true"><Artwork visible={visible} /></div>
  }
  return <div ref={ref} className={`membership-scene scene-${productId}`} data-paused={!visible}>
    <div className="membership-visual" aria-hidden="true">
      {productId === 'duolingo' ? <>
        <span className="duo-word word-hello">Hello!</span><span className="duo-word word-bonjour">Bonjour</span>
        <DuoAnimation visible={visible} /><span className="membership-duration">365<span>{t('天，继续学习')}</span></span>
      </> : <>
        <div className="gemini-orbit orbit-outer" /><div className="gemini-orbit orbit-inner" />
        <div className="gemini-star"><GeminiMark /></div>
        <span className="gemini-spark spark-one">✦</span><span className="gemini-spark spark-two">✦</span>
        <GeminiDuration />
      </>}
    </div>
  </div>
}
