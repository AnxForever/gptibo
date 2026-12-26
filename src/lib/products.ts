import { ORDER_PLANS, PLANS, type PlanId } from './demo-orders'
import { museBoostQuantity } from '../../shared/muse-boost'

export const PRODUCTS = [
  { id: 'x-premium', name: 'X Premium', category: '社交订阅', tagline: '你的账号，更多可能。', description: '选择 3 或 6 个月 Premium，继续你的精彩。', pitch: '只需 X 用户名，无需密码。', badge: '个人账号', unit: '份', quantity: '所选订阅周期', method: '账号充值', defaultPlan: 'x-premium-3m' as PlanId },
  { id: 'chatgpt', name: 'ChatGPT', category: 'AI 订阅', tagline: '现成的 Plus，登录即用。', description: 'ChatGPT Plus 1 个月成品号，付款后自动交付账号资料。', pitch: '成品账号，付款确认后自动发货，邮箱、密码与 2FA 密钥可在订单页查看，也会发送至下单邮箱。支持 Codex（首次使用需自备手机号验证）；收到后直接登录即可，不需要修改 2FA。商品提供 1 个月质保，客户自行修改 2FA、使用第三方工具或违反 OpenAI 规定导致的问题除外。', badge: '成品号', unit: '月', quantity: '1 个月', method: '订单页与邮件交付账号资料', defaultPlan: 'chatgpt-plus-1m' as PlanId },
  { id: 'gemini', name: 'Gemini Plus', category: 'AI 订阅', tagline: '12 个月，把灵感带在身边', description: '现成 Gemini 账号，Plus 会员 12 个月，付款后自动交付账号资料。', pitch: '现成账号，付款确认后自动发货，账号邮箱与密码可在订单页查看，也会发送至邮箱。请首次登录后立即修改密码，不要转发给他人。', badge: '自动发货', unit: '12 个月', quantity: '12 个月', method: '订单页与邮件交付账号资料', defaultPlan: 'gemini-plus-6m' as PlanId },
  { id: 'duolingo', name: '多邻国', category: '语言学习', tagline: '一整年，和 Duo 一起学', description: '1 年会员，付款后自动交付兑换 CDK。', pitch: '给下一年的学习留个位置。付款确认后自动发货，兑换 CDK 与说明可在订单页查看，也会发送至邮箱。', badge: '自动发货', unit: '年', quantity: '1 年', method: '订单页与邮件领取 CDK', defaultPlan: 'duolingo-12m' as PlanId },
  { id: 'elevenlabs', name: 'ElevenLabs', category: 'AI 订阅', tagline: '把文字，变成声音', description: '现成稳定账号，Creator 会员 3 个月（131K 积分/月），付款后自动交付账号资料。', pitch: '现成稳定账号，付款确认后自动发货，邮箱、邮箱密码、Creator 密码与邮箱查看链接可在订单页查看。请在付款后 30 分钟内登录并修改密码，超时不再受理售后。', badge: '自动发货', unit: '3 个月', quantity: '3 个月', method: '订单页与邮件交付账号资料', defaultPlan: 'elevenlabs-creator-3m' as PlanId },
  { id: 'codex-sms', name: 'Codex 接码', category: '短信服务', tagline: '获取国际手机号，接收短信验证码', description: '付款后随机分配一个国际手机号，在订单内查看收到的短信验证码。', pitch: '付款后在订单中获取随机国际手机号（不支持指定国家），请把它填入需要验证的页面并选择「短信 (SMS)」发送；验证码到达后会自动显示在订单里。仅支持短信接收，请勿选择 WhatsApp。', badge: '单次服务', unit: '次', quantity: '1 次', method: '短信接码', defaultPlan: 'codex-sms-once' as PlanId },
  { id: 'muse', name: 'Muse AI', category: 'AI 订阅', tagline: '把灵感，变成作品。', description: 'Muse AI Token 代充与新用户邀请协助，按需选择。', pitch: 'Token 代充提交本人 Muse 账号的 6 位邀请码，付款后自动补充 Token；新用户邀请协助仅提供合法邀请码与兑换说明，您需要自行注册并在 48 小时内兑换，实际 token 以 Muse 到账为准。', badge: 'Token 代充 / 邀请协助', unit: '个', quantity: 'Token 代充 / 新用户邀请协助', method: '订单页与邮件交付代充结果或邀请码', defaultPlan: 'muse-boost-1b' as PlanId },
  { id: 'notion', name: 'Notion', category: '效率工具', tagline: '三个月，把想法收好。', description: 'Notion Business 3 个月，付款后自动交付开通资料。', pitch: '付款确认后自动发货，开通资料可在订单页查看，也会发送至邮箱。请按邮件正文使用，不要转发给他人。', badge: '自动发货', unit: '3 个月', quantity: '3 个月', method: '订单页与邮件交付开通资料', defaultPlan: 'notion-business-3m' as PlanId },
  { id: 'devin', name: 'Devin Max', category: 'AI 订阅', tagline: '你的 AI 工程师，替你写代码', description: 'Devin Max 1 个月，付款后人工交付专属开通链接。', pitch: '仅 1 份。付款确认后，专属开通链接会发送到下单邮箱，也可以在订单页查看。链接仅限本订单使用，请勿转发给他人。', badge: '人工发货', unit: '1 个月', quantity: '1 个月', method: '订单页与邮件交付领取链接', defaultPlan: 'devin-max-1m' as PlanId },
  { id: 'gmail', name: 'Gmail 账号', category: '邮箱账号', tagline: '美国个人白号，资料自动交付', description: '美国长效个人 Gmail 白号，带 2FA 与验证链接。', pitch: '填写可正常收件的邮箱，付款确认后自动发送账号资料。请在购买当天首次登录，并提前确认登录环境与质保范围。', badge: '个人白号', unit: '个', quantity: '1 个账号', method: '自动邮件发货', defaultPlan: 'gmail-account' as PlanId },
  { id: 'adobe', name: 'Adobe Creative Cloud', category: '设计工具', tagline: '全家桶，一个月随心创作。', description: 'Adobe Creative Cloud 全家桶 1 个月成品号，付款后自动交付账号资料。', pitch: '付款确认后自动发货，完整账号资料可在订单页查看，也会发送至下单邮箱。请收到后尽快登录并修改密码，不要转发给他人；购买前请自行确认所需应用、地区与账号使用限制。', badge: '自动发货', unit: '1 个月', quantity: '1 个月', method: '订单页与邮件交付账号资料', defaultPlan: 'adobe-creative-cloud-1m' as PlanId },
] as const
export type ProductId = typeof PRODUCTS[number]['id']
export const SMS_STEPS = ['选择付款', '获取手机号', '查询结果'] as const
export const UPCOMING_PRODUCTS = [
  { id: 'claude', name: 'Claude', category: 'AI 订阅', description: 'Claude 订阅服务，暂未开放购买。', tags: ['套餐待公布', '交付方式待公布'] },
  { id: 'grok', name: 'Grok', category: 'AI 订阅', description: 'Grok 订阅服务，暂未开放购买。', tags: ['套餐待公布', '交付方式待公布'] },
  { id: 'cursor', name: 'Cursor', category: '开发工具', description: 'Cursor Pro 订阅，暂未开放购买。', tags: ['套餐待公布', '交付方式待公布'] },
  { id: 'perplexity', name: 'Perplexity', category: 'AI 订阅', description: 'Perplexity Pro 订阅，暂未开放购买。', tags: ['套餐待公布', '交付方式待公布'] },
  { id: 'canva', name: 'Canva', category: '设计工具', description: 'Canva Pro 与团队席位，暂未开放购买。', tags: ['套餐待公布', '交付方式待公布'] },
] as const
export function productPlans(id: ProductId) { return PLANS.filter(plan => plan.productId === id) }
export function productForPlan(planId: PlanId) { return PRODUCTS.find(product => product.id === ORDER_PLANS.find(plan => plan.id === planId)!.productId)! }
// Order rows and payment cards follow the purchased plan, not the shelf's current
// copy, so historical Muse ready-account orders keep their own quantity label.
export function planQuantityLabel(plan: string, productId: string, fallback: string) {
  if (productId !== 'muse') return fallback
  const quantityB = museBoostQuantity(plan)
  if (quantityB !== null) return `${quantityB}B Token`
  return plan === 'muse-invite-assist' ? '1 个邀请码' : '成品号'
}
export { readStorefrontPage as readPage } from './storefront-routing'
