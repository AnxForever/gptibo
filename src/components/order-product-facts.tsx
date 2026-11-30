import type { ReactNode, RefObject } from 'react'
import type { DeliverySummary } from '../../shared/email-products'
import type { ServerOrder } from '@/lib/use-store'
import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { ProductMark } from './brand'

type Receipt = Pick<ServerOrder, 'planName' | 'price' | 'paymentSummary' | 'customerEmail'> & {
  delivery?: Pick<DeliverySummary, 'status' | 'sentAt'>
}

const mailStatus: Record<DeliverySummary['status'], string> = {
  waiting: '尚未发出', draft: '尚未发出', sending: '正在发送', unknown: '发送结果待核对', sent: '已发出',
}

function ReceiptField({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <div>
    <dt>{label}<span className="order-facts-separator" aria-hidden="true"> --- </span></dt>
    <dd className={className}>{children}</dd>
  </div>
}

export function OrderProductFacts({ order, fallbackPlanName, headingRef }: {
  order: Receipt; fallbackPlanName: string; headingRef: RefObject<HTMLHeadingElement | null>
}) {
  const { locale, t } = useStorefrontI18n()
  const total = order.paymentSummary?.amountCents ?? Math.round(order.price * 100)
  const delivery = order.delivery
  const sentAt = delivery?.status === 'sent' && delivery.sentAt && delivery.sentAt > 0 ? new Date(delivery.sentAt) : null
  const emailStatus = !delivery ? '暂无发件记录' : Object.hasOwn(mailStatus, delivery.status) ? mailStatus[delivery.status] : '发送结果待核对'

  return <section className="order-product-facts" aria-label={t('商品信息')}>
    <div className="order-facts-heading"><h3 ref={headingRef} tabIndex={-1}>{t('商品信息')}</h3><span>{t('数量 × 1')}</span></div>
    <dl>
      <ReceiptField label={t('商品名称')} className="order-facts-product"><ProductMark small productId="elevenlabs" />ElevenLabs</ReceiptField>
      <ReceiptField label={t('购买套餐')}>{t(order.planName?.trim() || fallbackPlanName)}</ReceiptField>
      <ReceiptField label={t('订单金额')} className="order-facts-amount">¥{(total / 100).toFixed(2)}</ReceiptField>
      <ReceiptField label={t('收件邮箱')}>{order.customerEmail || t('未记录')}
        {order.customerEmail && <small>{t('下单时填写，用于接收发货通知。')}</small>}
      </ReceiptField>
      <ReceiptField label={t('发货邮件')}>{t(emailStatus)}
        {sentAt && Number.isFinite(sentAt.getTime()) && <time dateTime={sentAt.toISOString()}>
          {sentAt.toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </time>}
      </ReceiptField>
    </dl>
  </section>
}
