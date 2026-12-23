import { useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronRight, CircleHelp, Clock3, LayoutGrid, Mail, ReceiptText, Search, Sparkles, Terminal } from 'lucide-react'
import { EMAIL_PRODUCTS, productNameForId } from '../../shared/email-products'
import { normalizeProductOrder } from '../../shared/product-order'
import { isXGiftPlan, xgiftPlans } from '../../shared/xgift-products'
import type { CatalogPlan } from '@/lib/api'
import { catalogOfferSummary, catalogStartingPrice, catalogSubscriptionPlans, formatCatalogPrice } from '@/lib/catalog-display'
import { UPCOMING_PRODUCTS } from '@/lib/products'
import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { storefrontHref } from '@/lib/storefront-routing'
import { ProductMark } from './brand'
import { LaunchInterestDialog, type InterestProduct } from './launch-interest-dialog'
import { MembershipScene } from './membership-scene'
import { SubscriptionDeck } from './subscription-deck'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { XPremiumScene } from './x-premium'
import '@/styles/storefront-home.css'

const categories = [
  { id: 'all', name: '全部商品', icon: LayoutGrid },
  { id: 'ai', name: 'AI 订阅', icon: Sparkles },
  { id: 'learning', name: '语言学习', icon: Sparkles },
  { id: 'mail', name: '邮箱账号', icon: Mail },
  { id: 'tool', name: '工具服务', icon: Terminal },
] as const

type Category = typeof categories[number]['id']
type ShelfItem = {
  id: string; group: Exclude<Category, 'all'>; name: string; spec: string; badge?: string; keywords?: string
  price?: number | null; unit?: string; stock?: number | null; artwork?: ReactNode
  compact?: boolean; choosePlan?: boolean; upcoming?: InterestProduct
}

type CatalogProps = {
  catalogReady: boolean; error?: string; productOrder?: readonly string[]; hiddenProductIds?: readonly string[]
  onHelp: () => void; onOrders: () => void; onNavigate: (page: string) => void; offers: CatalogPlan[]
}

function CatalogSkeleton() {
  return <div className="store-featured store-catalog-skeleton" aria-hidden="true">
    {[0, 1, 2, 3].map(index => <div key={index} className="store-product store-skeleton-card">
      <span className="store-skeleton-title" /><span className="store-skeleton-spec" />
      <div className="store-skeleton-art"><span /></div>
      <div className="store-product-bottom"><span className="store-skeleton-price" /><span className="store-skeleton-action" /></div>
    </div>)}
  </div>
}

function StockNote({ stock }: { stock?: number | null }) {
  const { t } = useStorefrontI18n()
  if (stock == null) return null
  const status = stock <= 0 ? ' is-empty' : stock <= 3 ? ' is-low' : ''
  return <span className={'store-stock' + status}><i aria-hidden="true" />
    {stock > 0 ? t('剩余 {count} 件', { count: stock }) : t('已售罄')}
  </span>
}

function ProductCard({ item, onNavigate, onInterest }: {
  item: ShelfItem; onNavigate: CatalogProps['onNavigate']; onInterest: (product: InterestProduct) => void
}) {
  const { t } = useStorefrontI18n()
  const { id, name, price, unit, stock, upcoming } = item
  const page = 'product/' + id
  const navigate = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    onNavigate(page)
  }
  if (item.compact) {
    const contents = <><ProductMark small productId={id} /><span><strong>{name}</strong><small>{item.spec}</small></span><ChevronRight size={16} aria-hidden="true" /></>
    return upcoming
      ? <Button variant="ghost" className="store-compact" data-product={id} aria-label={t('{product} 上线提醒', { product: name })} aria-haspopup="dialog" onClick={() => onInterest(upcoming)}>{contents}</Button>
      : <a className="store-compact" data-product={id} href={storefrontHref(page)} onClick={navigate}>{contents}</a>
  }

  const label = t(stock === 0 ? '查看详情' : item.choosePlan ? '选择套餐' : '查看商品')
  const membership = id !== 'gmail' && id !== 'chatgpt'
  return <article className={'store-product' + (membership ? ' membership-product' : '') + (id === 'x-premium' ? ' x-product' : '')} data-product={id}>
    <div className="store-product-heading"><h3>{name}</h3>{item.badge && <span>{item.badge}</span>}</div>
    <p className="store-spec">{item.spec}</p>
    {item.artwork}
    <div className="store-product-bottom">
      <div className="store-price-block">
        <span className="store-starting-price">{price == null ? <small>{t('价格暂不可用')}</small> : <>¥{formatCatalogPrice(price)}{unit && <small>{unit}</small>}</>}</span>
        <StockNote stock={stock} />
      </div>
      <a className="store-action" aria-label={`${label} · ${name}`} href={storefrontHref(page)} onClick={navigate}>{label}</a>
    </div>
  </article>
}

export function ProductCatalog({ onHelp, onOrders, onNavigate, offers, catalogReady, error, productOrder = [], hiddenProductIds = [] }: CatalogProps) {
  const { t } = useStorefrontI18n()
  const [category, setCategory] = useState<Category>('all')
  const [query, setQuery] = useState('')
  const [interest, setInterest] = useState<InterestProduct>()
  const [interestOpen, setInterestOpen] = useState(false)
  const available = offers.filter(offer => offer.enabled)
  const cards: ShelfItem[] = []
  const plans = catalogSubscriptionPlans(offers)
  const chatgpt = available.find(offer => offer.id === 'chatgpt-plus-1m')
  if (plans.some(plan => plan.enabled)) {
    const single = plans.length === 1
    cards.push({
      id: 'chatgpt', group: 'ai', name: 'ChatGPT', keywords: 'ChatGPT Plus 成品号',
      badge: single && chatgpt && chatgpt.supports_warranty !== false ? t('1 个月质保') : undefined,
      spec: t('成品号 · Plus 1 个月 · 自动发货'), price: catalogStartingPrice(offers), unit: single ? t(' / 月') : t(' 起'),
      stock: chatgpt?.stock, choosePlan: !single, artwork: <SubscriptionDeck plans={plans} />,
    })
  }

  const listedEmailProducts = new Set<string>()
  for (const [planId, product] of Object.entries(EMAIL_PRODUCTS)) {
    const id = product.productId
    if (id === 'gmail' || id === 'chatgpt' || 'legacy' in product || listedEmailProducts.has(id)) continue
    const offer = available.find(plan => plan.id === planId)
    if (!offer) continue
    listedEmailProducts.add(id)
    const name = id === 'elevenlabs' ? 'ElevenLabs Creator' : id === 'notion' ? 'Notion Business' : t(productNameForId(id))
    const muse = id === 'muse'
    const museOffers = muse ? available.filter(plan => plan.product_id === 'muse') : []
    cards.push({
      id, name, group: id === 'duolingo' ? 'learning' : id === 'notion' || id === 'adobe' ? 'tool' : 'ai', keywords: product.name,
      badge: t(muse ? '成品号 / 邀请协助' : product.duration + '会员'),
      spec: muse ? t('成品号 · 新用户邀请协助') : `${t(product.label)} · ${t('manual' in product ? '人工发货' : '自动发货')}`,
      price: muse ? Math.min(...museOffers.map(plan => plan.price_cents)) / 100 : offer.price_cents / 100,
      stock: muse ? null : offer.stock,
      unit: muse ? t(' / 个') : ' / ' + t(product.duration), artwork: <MembershipScene productId={id} />,
    })
  }

  const xOffers = available.filter(offer => offer.product_id === 'x-premium')
  const x = catalogOfferSummary(xOffers)
  if (x.lowest) {
    const terms = xOffers.flatMap(offer => isXGiftPlan(offer.id) ? [xgiftPlans[offer.id].months] : []).sort((a, b) => a - b)
    const termLabel = terms.join(' / ')
    const spec = termLabel === '3 / 6' ? t('3 / 6 个月 · 你的账号，继续精彩') : terms.length ? t('{months} 个月 · 个人账号充值', { months: termLabel }) : t('会员订阅')
    cards.push({
      id: 'x-premium', name: 'X Premium', group: 'tool', keywords: '推特 Twitter 会员赠送', spec, badge: t('会员订阅'),
      price: x.lowest.price_cents / 100, unit: xOffers.length > 1 ? t(' 起') : undefined, stock: x.stock, choosePlan: xOffers.length > 1,
      artwork: <XPremiumScene termLabel={termLabel} />,
    })
  }
  const gmail = available.find(offer => offer.id === 'gmail-account')
  if (gmail) cards.push({
    id: 'gmail', name: t('Gmail 账号'), group: 'mail', keywords: '邮箱账号 email accounts 2FA',
    badge: t('美国个人白号'), spec: t('带 2FA · 账号资料自动邮件交付'), price: gmail.price_cents / 100, unit: t(' / 个'), stock: gmail.stock,
    artwork: <div className="store-mail-art" aria-hidden="true"><div className="store-envelope" /><span className="store-envelope-label"><Mail size={16} />Gmail</span></div>,
  })
  for (const product of UPCOMING_PRODUCTS) {
    if (!available.some(offer => offer.product_id === product.id)) continue
    cards.push({ id: product.id, group: product.category === 'AI 订阅' ? 'ai' : 'tool', name: product.name, spec: t('待上架'), compact: true, upcoming: product })
  }
  const sms = available.find(offer => offer.id === 'codex-sms-once')
  if (sms) cards.push({
    id: 'codex-sms', group: 'tool', compact: true, name: t('Codex 接码'), keywords: 'Codex 接码 SMS verification', spec: t('按次服务'),
  })

  const listed = cards.filter(item => !hiddenProductIds.includes(item.id))
  const needle = query.trim().toLowerCase()
  const matches = listed.filter(item => [item.id, item.name, item.spec, item.badge, item.keywords, item.unit].join(' ').toLowerCase().includes(needle))
  const countOf = (group: Category) => group === 'all' ? matches.length : matches.filter(item => item.group === group).length
  const shown = matches.filter(item => category === 'all' || item.group === category)
  const order = new Map<string, number>(normalizeProductOrder(productOrder).map((id, i) => [id, i]))
  shown.sort((a, b) => (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size))
  const groups: ShelfItem[][] = []
  for (const item of shown) {
    const last = groups.at(-1)
    if (last && Boolean(last[0].compact) === Boolean(item.compact)) last.push(item)
    else groups.push([item])
  }

  return <section id="catalog-products" className="store-home page-width" aria-label={t('商品目录')}>
    <aside className="store-sidebar" aria-label={t('商品分类')}>
      <span className="store-sidebar-label">{t('浏览商品')}</span>
      <div className="store-categories" role="group" aria-label={t('按品类筛选')}>
        {categories.filter(({ id }) => id === 'all' || listed.some(item => item.group === id)).map(({ id, name, icon: Icon }) =>
          <Button key={id} variant="ghost" aria-pressed={category === id} onClick={() => setCategory(id)}>
            <Icon size={16} />{t(name)}<small className="store-category-count">{countOf(id)}</small>
          </Button>)}
      </div>
      <div className="store-sidebar-links"><Button variant="ghost" onClick={onOrders}><Clock3 size={16} />{t('继续我的订单')}</Button><Button variant="ghost" onClick={onHelp}><CircleHelp size={16} />{t('购买帮助')}</Button></div>
    </aside>
    <div className="store-content" aria-busy={!catalogReady && !error}>
      <div className="store-toolbar"><div className="store-toolbar-title">
        <h2>{t(needle ? '搜索结果' : category === 'all' ? '为你精选。' : categories.find(c => c.id === category)!.name)}</h2>
        {catalogReady && shown.length > 0 && <span className="store-count">{t(shown.length === 1 ? '共 1 件商品' : '共 {count} 件商品', { count: shown.length })}</span>}
      </div><label className="store-search"><Search size={15} /><Input aria-label={t('搜索商品')} placeholder={t('搜索商品')} value={query} onChange={e => setQuery(e.target.value)} /></label></div>
      {!catalogReady ? error ? <p className="store-empty" role="status">{t('商品暂时加载失败，请点击上方重试。')}</p> : <>
        <span className="sr-only" role="status">{t('正在加载商品')}</span><CatalogSkeleton />
      </> : <>
        {groups.map(group => <div key={group[0].id} className={(group[0].compact ? 'store-compact-grid' : 'store-featured') + ' store-product-group' + (group.length === 1 ? ' is-single' : '')}>
          {group.map(item => <div key={item.id} className="store-card-enter reveal-in" style={{ animationDelay: `${Math.min(shown.indexOf(item), 6) * 40}ms` }}>
            <ProductCard item={item} onNavigate={onNavigate} onInterest={product => { setInterest(product); setInterestOpen(true) }} />
          </div>)}
        </div>)}
        {!shown.length && <p className="store-empty" role="status">{t(listed.length ? '没有找到相关商品，试试其他名称。' : '本店暂无在售商品。')}</p>}
      </>}
      <p className="store-order-note"><ReceiptText size={15} />{t('付款、交付与售后，都可以在')}<button onClick={onOrders}>{t('「我的订单」')}</button>{t('中继续。')}</p>
    </div>
    {interest && <LaunchInterestDialog key={interest.id} product={interest} open={interestOpen} onOpenChange={setInterestOpen} />}
  </section>
}
