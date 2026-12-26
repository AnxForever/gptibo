import { MembershipScene } from './membership-scene'
import { useState } from 'react'
import { ArrowDown, ArrowRight, Check, ChevronRight, CircleHelp, KeyRound, LockKeyhole, ShieldCheck, Sparkles, UserRound, Wallet } from 'lucide-react'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { RadioGroup, RadioGroupItem } from './ui/radio-group'
import { ProductMark } from './brand'
import type { PRODUCTS, productPlans } from '@/lib/products'
import { EMAIL_PRODUCT_IDS, isManualDelivery as planNeedsStaff } from '../../shared/email-products'
import { isMuseBoostPlan, MUSE_BOOST_MAX_B, MUSE_BOOST_MIN_B, museBoostPlanId, museBoostQuantity } from '../../shared/muse-boost'
import type { PlanId } from '@/lib/demo-orders'
import type { useStore } from '@/lib/use-store'

export type PurchasePlan = Omit<ReturnType<typeof productPlans>[number], 'price'> & { price: number; enabled: boolean }
type Props = {
  product: typeof PRODUCTS[number]; plans: PurchasePlan[]; plan: PurchasePlan; selected: PlanId
  store: Pick<ReturnType<typeof useStore>, 'busy' | 'ready' | 'checkoutEnabled'> & Partial<Pick<ReturnType<typeof useStore>, 'catalog'>>
  setSelected: (id: PlanId) => void; beginPurchase: () => void; help: () => void; onGuide: () => void
}

function BoostQuantityInput({ quantity, onQuantity }: { quantity: number; onQuantity: (quantity: number) => void }) {
  const [input, setInput] = useState(String(quantity))
  return <label className="muse-boost-quantity-field" htmlFor="muse-boost-quantity">数量（B）
    <input id="muse-boost-quantity" type="number" min={MUSE_BOOST_MIN_B} max={MUSE_BOOST_MAX_B} step={1} inputMode="numeric" value={input} onChange={event => {
      const raw = event.target.value
      setInput(raw)
      const next = Number(raw)
      if (/^\d+$/.test(raw) && next >= MUSE_BOOST_MIN_B && next <= MUSE_BOOST_MAX_B) onQuantity(next)
    }} onBlur={() => { if (!/^\d+$/.test(input) || Number(input) < MUSE_BOOST_MIN_B || Number(input) > MUSE_BOOST_MAX_B) setInput(String(quantity)) }} />
    <span>B</span>
  </label>
}

function accountSummaryFacts(productId: string, supportsWarranty: boolean, manualEmail: boolean, boost = false) {
  switch (productId) {
    case 'chatgpt':
      return [
        { label: '交付内容', value: '成品号邮箱与密码', icon: KeyRound },
        { label: '发货速度', value: '付款后自动发货', icon: Sparkles },
        { label: '售后质保', value: supportsWarranty ? '1 个月质保 · 首次登录即改密' : '不支持售后质保', icon: ShieldCheck },
      ]
    case 'gmail':
      return [
        { label: '交付内容', value: '邮箱资料、2FA 与验证链接', icon: KeyRound },
        { label: '发货速度', value: '付款后自动邮件发货', icon: Sparkles },
        { label: '售后质保', value: supportsWarranty ? '购买当天首次登录质保' : '不支持售后质保', icon: ShieldCheck },
      ]
    case 'elevenlabs':
      return [
        { label: '交付内容', value: '邮箱、密码与查看链接', icon: KeyRound },
        { label: '发货速度', value: '付款后自动发货', icon: Sparkles },
        { label: '售后要求', value: supportsWarranty ? '30 分钟内登录改密' : '30 分钟内改密 · 不支持质保', icon: ShieldCheck },
      ]
    case 'gemini':
      return [
        { label: '交付内容', value: '成品号邮箱与密码', icon: KeyRound },
        { label: '发货速度', value: '付款后自动发货', icon: Sparkles },
        { label: '售后质保', value: supportsWarranty ? '订单页可查 · 首次登录即改密' : '不支持售后质保', icon: ShieldCheck },
      ]
    case 'muse':
      if (boost) return [
        { label: '填写信息', value: '本人 Muse 账户的 6 位邀请码', icon: KeyRound },
        { label: '发货速度', value: '付款后自动代充', icon: Sparkles },
        { label: '结果查询', value: '原订单查看处理状态', icon: ShieldCheck },
      ]
      return manualEmail ? [
        { label: '交付内容', value: '合法邀请码与兑换说明', icon: KeyRound },
        { label: '发货速度', value: '付款后人工发货', icon: Sparkles },
        { label: '兑换说明', value: '自行注册 · 48 小时内兑换 · 不承诺固定 token', icon: ShieldCheck },
      ] : [
        { label: '交付内容', value: 'Muse AI 账号资料', icon: KeyRound },
        { label: '发货速度', value: '付款后自动发货', icon: Sparkles },
        { label: '售后说明', value: supportsWarranty ? '2 小时登录质保 · 首次登录即结束' : '不支持质保 · 收到后尽快登录', icon: ShieldCheck },
      ]
    case 'notion':
      return [
        { label: '交付内容', value: 'Business 开通资料', icon: KeyRound },
        { label: '发货速度', value: '付款后自动发货', icon: Sparkles },
        { label: '使用方式', value: '订单页与邮件同步查收', icon: ShieldCheck },
      ]
    case 'devin':
      return [
        { label: '交付内容', value: '专属开通链接（限量 1 份）', icon: KeyRound },
        { label: '发货方式', value: manualEmail ? '付款后人工发货' : '付款后自动发货', icon: Sparkles },
        { label: '售后说明', value: supportsWarranty ? '订单页与邮件同步查收' : '不支持售后质保', icon: ShieldCheck },
      ]
    default:
      return null
  }
}

export function PurchaseWorkspace({ product, plans, plan, selected, store, setSelected, beginPurchase, help, onGuide }: Props) {
  const isXGift = product.id === 'x-premium'
  const isGmail = product.id === 'gmail'
  const isEmail = EMAIL_PRODUCT_IDS.has(product.id)
  // Manual email plans are pasted by staff after payment, so the copy must not
  // promise automatic delivery.
  const manualEmail = isEmail && planNeedsStaff(plan.id)
  const offer = store.catalog?.find(p => p.id === plan.id)
  const purchaseNote = offer?.purchase_note
  const supportsWarranty = offer ? offer.supports_warranty !== false : product.id === 'muse' ? plan.id === 'muse-2b' : true
  const stock = offer?.stock ?? null
  const isSms = product.id === 'codex-sms'
  const isMuse = product.id === 'muse'
  const museBoost = isMuseBoostPlan(plan.id)
  const museInvite = plan.id === 'muse-invite-assist'
  const boostQuantity = museBoostQuantity(plan.id) ?? 1
  const museTab = museBoost ? 'boost' : museInvite ? 'assist' : 'ready'
  const enabledPlans = isMuse ? plans.filter(item => item.enabled) : plans
  const readyPlans = enabledPlans.filter(item => !isMuseBoostPlan(item.id) && item.id !== 'muse-invite-assist')
  const boostPlans = enabledPlans.filter(item => isMuseBoostPlan(item.id))
  const assistPlans = enabledPlans.filter(item => item.id === 'muse-invite-assist')
  const museTabs: { id: 'ready' | 'boost' | 'assist'; label: string; first: PlanId }[] = []
  if (isMuse) {
    if (readyPlans.length) museTabs.push({ id: 'ready', label: '成品号', first: readyPlans[0].id })
    if (boostPlans.length) museTabs.push({ id: 'boost', label: 'Token 代充', first: boostPlans[0].id })
    if (assistPlans.length) museTabs.push({ id: 'assist', label: '新用户邀请协助', first: assistPlans[0].id })
  }
  const visiblePlans = isMuse ? (museTab === 'boost' ? boostPlans : museTab === 'assist' ? assistPlans : readyPlans) : plans
  const singlePlan = visiblePlans.length === 1
  const purchaseKind = isMuse ? (museBoost ? 'Token 代充' : museInvite ? '邀请协助' : product.quantity) : product.quantity
  const purchaseQuantity = isMuse ? (museBoost ? `${boostQuantity}B` : museInvite ? '1 个邀请码' : product.quantity) : product.quantity
  const accountFacts = isEmail ? accountSummaryFacts(product.id, supportsWarranty, manualEmail, museBoost) : null
  const availabilityLabel = !store.checkoutEnabled || !plan.enabled ? '待开放' : stock === 0 ? '已售罄' : stock != null ? `现货 · 剩余 ${stock} 件` : '可购买'
  const availabilityTone = !store.checkoutEnabled || !plan.enabled || stock === 0 ? 'is-muted' : stock != null && stock <= 3 ? 'is-low' : ''
  return (<section className="purchase-workspace page-width reveal-in delay-1" aria-label={product.name + ' 套餐选择'} id="subscriptions">
          <div className="product-area">
            <div className="product-topline"><span className="section-kicker">{singlePlan ? '01 / 商品规格' : '01 / 选择套餐'}</span><span className={`availability ${availabilityTone}`}><span />{availabilityLabel}</span></div>
            <div className="product-heading">
              <ProductMark productId={product.id} />
              <div>
                <h1>{product.name}</h1>
                <p key={selected} className="state-enter">{singlePlan && !isMuse ? product.tagline : plan.subtitle}</p>
              </div>
              <Badge variant="outline" className="personal-badge"><UserRound size={12} />{product.badge}</Badge>
            </div>
            <p className="product-pitch">{plan.renewalOnly ? '本套餐仅支持已有订阅续费，暂不支持新开。' : product.pitch}</p>
            {isEmail && !isGmail && (product.id === 'gemini' || product.id === 'duolingo' || product.id === 'elevenlabs') && <MembershipScene productId={product.id as 'gemini' | 'duolingo' | 'elevenlabs'} />}
            {accountFacts && <dl className="account-facts" aria-label="交付与质保说明">{accountFacts.map(({ label, value, icon: Icon }) => <div key={label}><dt><Icon size={13} aria-hidden="true" />{label}</dt><dd>{value}</dd></div>)}</dl>}
            {isMuse && museTabs.length > 1 && <div className="plan-options muse-tabs" role="tablist" aria-label="Muse 商品分类">{museTabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={museTab === tab.id} className={museTab === tab.id ? 'is-selected' : ''} onClick={() => setSelected(tab.first)}>{tab.label}</button>)}</div>}
            <div className="plan-label"><span>{museBoost ? '填写代充数量（1–30B 整数）' : singlePlan ? '当前在售规格' : '选择适合你的计划'}</span><span>{isXGift ? '一次购买' : isEmail ? '一次购买 · ' + purchaseKind : isSms ? '按次购买' : '按月订阅'}</span></div>
            {museBoost ? <div className="plan-option single-plan-card is-selected">
              <div className="single-plan-main">
                <div className="plan-option-top"><span>{plan.name}</span><span className="recommend-label">¥0.50 / B</span></div>
                <p>填写 1–30 的整数数量，提交本人 6 位邀请码，付款后自动代充。</p>
                <BoostQuantityInput key={museTab} quantity={boostQuantity} onQuantity={quantity => setSelected(museBoostPlanId(quantity))} />
              </div>
              <div className="plan-price"><span>¥</span><strong>{plan.price}</strong><span>/ {plan.name}</span></div>
            </div> : singlePlan ? <div className={`plan-option single-plan-card ${plan.enabled ? 'is-selected' : 'is-disabled'}`}>
              <div className="single-plan-main">
                <div className="plan-option-top"><span>{plan.name}</span>{plan.id === 'chatgpt-plus-1m' && <span className="recommend-label">现货成品号</span>}</div>
                <p>{plan.enabled ? plan.description : '暂停售卖'}</p>
              </div>
              <div className="plan-price"><span>¥</span><strong>{plan.price}</strong><span>/ {isMuse && museInvite ? '个邀请码' : product.unit}</span></div>
            </div> : <RadioGroup value={plan.id} onValueChange={v => setSelected(v as PlanId)} className="plan-options subscription-plans" aria-label="商品套餐">
              {visiblePlans.map(p => <label key={p.id} className={`plan-option ${plan.id === p.id ? 'is-selected' : ''}`}><div className="plan-option-top"><RadioGroupItem value={p.id} disabled={!p.enabled} id={`plan-${p.id}`} aria-label={`${product.name} ${p.name}${p.renewalOnly ? '，仅续费' : ''}`} /><span>{p.name}</span>{p.renewalOnly ? <Badge variant="outline" className="renewal-badge">仅续费</Badge> : p.id === 'chatgpt-plus-1m' && <span className="recommend-label">日常之选</span>}</div><p>{p.enabled ? p.description : '暂停售卖'}</p><div className="plan-price"><span>¥</span><strong>{p.price}</strong><span>/ {product.unit}</span></div></label>)}
            </RadioGroup>}
            <div className="plan-features" key={`features-${selected}`}>{plan.features.map(text => <span key={text}><Check size={14} />{text}</span>)}</div>
            {isEmail && purchaseNote && <p className="membership-purchase-note">{purchaseNote}</p>}{isXGift && <p className="membership-purchase-note">通过 X 官方赠送方式开通，付款前请核对用户名。</p>}<div className="product-bottom"><ShieldCheck size={15} /><span>{isXGift ? '无需提供密码' : isGmail ? '付款后自动邮件发货' : isEmail ? (manualEmail ? '人工发货 · 邮件交付' : '自动发货 · 邮件交付') : isSms ? '单次短信接码' : plan.renewalOnly ? '仅限已有订阅续费' : '自有账号开通'}</span><span className="dot-separator">·</span><span>订单进度可查</span><button className="text-button" onClick={help}>购买须知 <ChevronRight size={13} /></button></div>
          </div>
          <aside className="order-summary" aria-label="订单摘要"><div className="summary-title"><h2>你的订单</h2><Wallet size={18} /></div><div className="summary-product"><ProductMark small productId={product.id} /><div><strong>{product.name} <span key={selected} className="state-enter inline-block">{plan.name}</span></strong><p>{isXGift ? product.method : isEmail ? product.method : isSms ? '在订单中接收验证码' : plan.renewalOnly ? '仅续费 · 不支持新开' : '为自己的账号开通'}</p></div></div><dl className="summary-details"><div><dt>{isGmail ? '账号数量' : isSms ? '服务次数' : isMuse ? (museBoost ? '代充数量' : museInvite ? '交付内容' : '订阅周期') : '订阅周期'}</dt><dd>{museBoost ? `${boostQuantity}B` : isXGift ? plan.id === 'x-premium-3m' ? '3 个月' : '6 个月' : purchaseQuantity}</dd></div><div><dt>服务方式</dt><dd>{plan.renewalOnly ? '订阅续费' : product.method}</dd></div>{stock != null && <div><dt>当前库存</dt><dd className={stock <= 3 ? 'summary-stock-low' : undefined}>{stock > 0 ? `剩余 ${stock} 件` : '已售罄'}</dd></div>}<div><dt>支付方式</dt><dd>在线支付</dd></div></dl><div className="summary-total"><div><span>合计</span><span className="price-caption">{isXGift ? '一次购买' : isEmail ? '一次购买 · ' + purchaseKind : isSms ? '按次购买' : '按月订阅'}</span></div><div className="total-price" key={selected}><small>¥</small>{Math.floor(plan.price)}<span>.{plan.price.toFixed(2).split('.')[1]}</span></div></div><Button className="primary-action summary-cta" disabled={store.busy || !store.ready || !plan.enabled || !store.checkoutEnabled || stock === 0} onClick={beginPurchase}>{!store.ready ? '正在读取商品' : !plan.enabled ? '暂停售卖' : !store.checkoutEnabled ? '暂未开放购买' : stock === 0 ? '已售罄' : plan.renewalOnly ? '立即续费' : '立即购买'} <ArrowRight size={17} /></Button><p className="summary-note"><LockKeyhole size={12} />{store.checkoutEnabled ? '在线付款 · 订单进度可查' : '开放购买后可在线付款'}</p>
            {isXGift ? <div className="summary-footnote"><CircleHelp size={15} /><p>核对账号后再付款，<button onClick={onGuide}>查看充值步骤</button></p></div> : isEmail ? <div className="summary-footnote"><CircleHelp size={15} /><p>付款后请留意收件箱与垃圾邮件，<button onClick={onGuide}>查看交付步骤</button></p></div> : isSms ? <div className="summary-footnote"><CircleHelp size={15} /><p>第一次使用？<button onClick={onGuide}>看看如何接码</button></p><ArrowDown size={14} /></div>
              : <button type="button" className="summary-footnote summary-guide-entry" onClick={onGuide}><span className="summary-guide-signal" aria-hidden="true"><CircleHelp size={15} /></span><span className="summary-guide-copy"><span>第一次使用？</span><strong>观看充值流程动画</strong></span><ArrowDown size={14} aria-hidden="true" /></button>}
          </aside>
        </section>
  )
}
