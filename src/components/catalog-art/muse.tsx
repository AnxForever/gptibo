import { Plug, Ticket } from 'lucide-react'
import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { OfficialProductLogo } from '../official-product-logo'
import './muse.css'

export function MuseArtwork() {
  const { t } = useStorefrontI18n()
  return <div className="muse-conversation">
    <div className="muse-question">{t('周末出行，带什么？')}</div>
    <div className="muse-answer-row">
      <OfficialProductLogo productId="muse" />
      <div className="muse-answer-slot">
        <span className="muse-thinking"><i /><i /><i /></span>
        <div className="muse-reply">
          <span><Ticket size={14} />{t('证件和车票')}</span>
          <span><Plug size={14} />{t('手机充电器')}</span>
        </div>
      </div>
    </div>
  </div>
}
