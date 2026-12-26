import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ArrowDownNarrowWide, ArrowDownWideNarrow, ArrowUpDown, ChevronRight, Languages, LayoutGrid, Mail, ReceiptText, Search, SearchX, Sparkles, Terminal, X } from 'lucide-react'
import { EMAIL_PRODUCTS, productNameForId } from '../../shared/email-products'
import { normalizeProductOrder } from '../../shared/product-order'
import { isXGiftPlan, xgiftPlans } from '../../shared/xgift-products'
import type { CatalogPlan } from '@/lib/api'
import { catalogOfferSummary, catalogStartingPrice, catalogSubscriptionPlans, formatCatalogPrice, museShelfSummary } from '@/lib/catalog-display'
import { UPCOMING_PRODUCTS } from '@/lib/products'
import { useStorefrontI18n } from '@/lib/storefront-i18n'
import { storefrontHref } from '@/lib/storefront-routing'
import { ProductMark } from './brand'
import { LaunchInterestDialog, type InterestProduct } from './launch-interest-dialog'
import { MembershipScene } from './membership-scene'
import { SubscriptionDeck } from './subscription-deck'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { XPremiumScene } from './x-premium'
import '@/styles/storefront-home.css'

const categories = [
  { id: 'all', name: '全部商品', icon: LayoutGrid },
  { id: 'ai', name: 'AI 订阅', icon: Sparkles },
  { id: 'learning', name: '语言学习', icon: Languages },
  { id: 'mail', name: '邮箱账号', icon: Mail },
  { id: 'tool', name: '工具服务', icon: Terminal },
] as const

type Category = typeof categories[number]['id']
export type CatalogFilters = { category: Category; query: string; sort: 'default' | 'asc' | 'desc' }

type ShelfItem = {
  id: string; group: Exclude<Category, 'all'>; name: string; spec: string; badge?: string; keywords?: string
  price?: number | null; unit?: string; stock?: number | null; artwork?: ReactNode
  choosePlan?: boolean; upcoming?: InterestProduct
}

type CatalogProps = {
  catalogReady: boolean; error?: string; productOrder?: readonly string[]; hiddenProductIds?: readonly string[]
  headline?: string; description?: string
  filters: CatalogFilters; onFilter: (filters: CatalogFilters) => void
  onOrders: () => void; onNavigate: (page: string) => void; offers: CatalogPlan[]
}

function CatalogSkeleton() {
  return <div className="store-featured store-catalog-skeleton" aria-hidden="true">
    {[0, 1, 2].map(index => <div key={index} className="store-product store-skeleton-card">
      <div className="store-skeleton-art" />
      <span className="store-skeleton-title" /><span className="store-skeleton-spec" />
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
  if (upcoming) {
    return <Button variant="ghost" className="store-compact" data-product={id} aria-label={t('{product} 上线提醒', { product: name })} aria-haspopup="dialog" onClick={() => onInterest(upcoming)}>
      <ProductMark small productId={id} />
      <span><strong>{name}</strong><small>{item.spec}</small></span>
      <ChevronRight size={16} aria-hidden="true" />
    </Button>
  }

  const label = t(stock === 0 ? '查看详情' : item.choosePlan ? '选择套餐' : '查看商品')
  return <article className={id === 'x-premium' ? 'store-product x-product' : 'store-product'} data-product={id} data-sold-out={stock === 0 || undefined}>
    {item.artwork}
    <div className="store-product-heading"><h2>{name}</h2>{item.badge && <span>{item.badge}</span>}</div>
    <p className="store-spec">{item.spec}</p>
    <div className="store-product-bottom">
      <div className="store-price-block">
        <span className="store-starting-price">{price == null ? <small>{t('价格暂不可用')}</small> : <>¥{formatCatalogPrice(price)}{unit && <small>{unit}</small>}</>}</span>
        <StockNote stock={stock} />
      </div>
      <a id={'catalog-link-' + id} className="store-action" aria-label={`${label} · ${name}`} href={storefrontHref(page)} onClick={navigate}>
        <span>{label}<ChevronRight size={15} aria-hidden="true" /></span>
      </a>
    </div>
  </article>
}

export function ProductCatalog({ headline, description, filters, onFilter, onOrders, onNavigate, offers, catalogReady, error, productOrder = [], hiddenProductIds = [] }: CatalogProps) {
  const { t, locale } = useStorefrontI18n()
  const { query, sort } = filters
  const SortIcon = sort === 'asc' ? ArrowDownNarrowWide : sort === 'desc' ? ArrowDownWideNarrow : ArrowUpDown
  const search = useRef<HTMLInputElement>(null)
  const categoryBar = useRef<HTMLDivElement>(null)
  const sortOptions = [
    { value: 'default', label: t('默认排序') },
    { value: 'asc', label: t('价格从低到高') },
    { value: 'desc', label: t('价格从高到低') },
  ] as const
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
    const museSummary = muse ? museShelfSummary(available) : null
    cards.push({
      id, name, group: id === 'duolingo' ? 'learning' : id === 'notion' || id === 'adobe' ? 'tool' : 'ai', keywords: product.name,
      badge: muse ? undefined : t(product.duration + '会员'),
      spec: muse ? t(museSummary!.spec) : `${t(product.label)} · ${t('manual' in product ? '人工发货' : '自动发货')}`,
      price: muse ? museSummary!.price : offer.price_cents / 100,
      stock: muse ? null : offer.stock,
      unit: muse ? t(museSummary!.unit) : ' / ' + t(product.duration), artwork: <MembershipScene productId={id} />,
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
    cards.push({ id: product.id, group: product.category === 'AI 订阅' ? 'ai' : 'tool', name: product.name, spec: t('待上架'), upcoming: product })
  }
  const sms = available.find(offer => offer.id === 'codex-sms-once')
  if (sms) cards.push({
    id: 'codex-sms', group: 'tool', name: t('Codex 接码'), keywords: 'Codex 接码 SMS verification 验证码',
    spec: t('单次接码'), badge: t('按次服务'), price: sms.price_cents / 100, stock: sms.stock, unit: t(' / 次'),
    artwork: <div className="store-sms-art" aria-hidden="true">
      <div><ProductMark productId="codex-sms" /><span>Codex<strong>••• •••</strong></span></div>
    </div>,
  })

  const listed = cards.filter(item => !hiddenProductIds.includes(item.id))
  const visibleCategories = categories.filter(({ id }) => id === 'all' || listed.some(item => item.group === id))
  const category = visibleCategories.some(c => c.id === filters.category) ? filters.category : 'all'
  useLayoutEffect(() => {
    const bar = categoryBar.current
    const active = bar?.querySelector<HTMLElement>('[aria-pressed=true]')
    if (!bar || !active) return
    const left = active.offsetLeft
    if (left < bar.scrollLeft || left + active.offsetWidth > bar.scrollLeft + bar.clientWidth) {
      bar.scrollLeft = left - (bar.clientWidth - active.offsetWidth) / 2
    }
  }, [category, locale, visibleCategories.length])

  const terms = query.trim().toLowerCase().split(/\s+/)
  const matches = listed.filter(item => {
    const text = [item.id, item.name, item.spec, item.badge, item.keywords, item.unit].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  })
  const countOf = (group: Category) => group === 'all' ? matches.length : matches.filter(item => item.group === group).length
  const shown = matches.filter(item => category === 'all' || item.group === category)
  const order = new Map<string, number>(normalizeProductOrder(productOrder).map((id, i) => [id, i]))
  shown.sort((a, b) => {
    if (sort !== 'default') {
      if (a.price == null && b.price != null) return 1
      if (b.price == null && a.price != null) return -1
      if (a.price != null && b.price != null && a.price !== b.price) {
        return sort === 'asc' ? a.price - b.price : b.price - a.price
      }
    }
    return (order.get(a.id) ?? order.size) - (order.get(b.id) ?? order.size)
  })
  const groups: ShelfItem[][] = []
  for (const item of shown) {
    const last = groups.at(-1)
    if (last && Boolean(last[0].upcoming) === Boolean(item.upcoming)) last.push(item)
    else groups.push([item])
  }

  function clearSearch() {
    onFilter({ ...filters, query: '' })
    search.current?.focus()
  }

  return <section id="catalog-products" className="store-home page-width" aria-label={t('商品目录')}>
    <div className="store-toolbar">
      <div className="store-intro">
        <h1>{headline || t('会员订阅与工具服务')}</h1>
        <span className="store-count" role="status">
          {catalogReady && t(shown.length === 1 ? '共 1 件商品' : '共 {count} 件商品', { count: shown.length })}
        </span>
        {description && <p>{description}</p>}
      </div>
      <div className="store-controls">
        <div className="store-search">
          <Search size={17} aria-hidden="true" />
          <Input ref={search} aria-label={t('搜索商品')} placeholder={t('搜索商品')} value={query}
            onChange={event => onFilter({ ...filters, query: event.target.value })}
            onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) clearSearch()
            }} />
          {query && <button aria-label={t('清除搜索')} onClick={clearSearch}><X size={16} /></button>}
        </div>
        <Select value={sort} items={sortOptions} onValueChange={value => {
          if (value) onFilter({ ...filters, sort: value })
        }}>
          <SelectTrigger className="store-sort" data-sort={sort} aria-label={t('商品排序')}>
            <SortIcon aria-hidden="true" /><SelectValue />
          </SelectTrigger>
          <SelectContent className="motion-popover min-w-44 p-1" align="end" alignItemWithTrigger={false}>
            {sortOptions.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </div>
    <div className="store-categories" role="group" ref={categoryBar} aria-label={t('按品类筛选')}>
      {visibleCategories.map(({ id, name, icon: Icon }) =>
        <Button key={id} variant="ghost" aria-pressed={category === id} onClick={() => onFilter({ ...filters, category: id })}>
          <Icon size={16} aria-hidden="true" />{t(name)}<small>{countOf(id)}</small>
        </Button>)}
    </div>
    <div className="store-content" aria-busy={!catalogReady && !error}>
      {!catalogReady ? error ? <p className="store-empty" role="status">{t('商品暂时加载失败，请点击上方重试。')}</p> : <>
        <span className="sr-only" role="status">{t('正在加载商品')}</span><CatalogSkeleton />
      </> : <>
        {groups.map(group => <div key={group[0].id} className={(group[0].upcoming ? 'store-compact-grid' : 'store-featured') + ' store-product-group' + (group.length === 1 ? ' is-single' : '')}>
          {group.map(item => <ProductCard key={item.id} item={item} onNavigate={onNavigate} onInterest={product => { setInterest(product); setInterestOpen(true) }} />)}
        </div>)}
        {!shown.length && <div className="store-empty" role="status">
          <SearchX size={30} aria-hidden="true" />
          <p>{t(!listed.length ? '本店暂无在售商品。' : matches.length ? '当前分类下没有匹配的商品。' : '没有找到相关商品，试试其他名称。')}</p>
          {listed.length > 0 && <Button variant="outline" onClick={() => {
            onFilter({ ...filters, category: 'all', query: matches.length ? query : '' })
            search.current?.focus()
          }}>{t(matches.length ? '在全部分类中查看' : '清除筛选')}</Button>}
        </div>}
      </>}
      <p className="store-order-note"><ReceiptText size={15} />{t('付款、交付与售后，都可以在')}<button onClick={onOrders}>{t('「我的订单」')}</button>{t('中继续。')}</p>
    </div>
    {interest && <LaunchInterestDialog key={interest.id} product={interest} open={interestOpen} onOpenChange={setInterestOpen} />}
  </section>
}
