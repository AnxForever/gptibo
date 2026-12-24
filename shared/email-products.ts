import { isXGiftPlan } from './xgift-products.ts'
import { museBoostQuantity } from './muse-boost.ts'
export const EMAIL_PRODUCTS = {
  'gmail-account': { productId: 'gmail', name: 'Gmail 邮箱账号', kind: 'cdk', label: '账号资料', duration: '1 个账号' },
  // The retired `plus` row stays out of this map: it was sold as an own-account
  // top-up, and its historical orders must keep the recharge flow. This new row
  // is the ready-made account the shop actually sells now.
  'chatgpt-plus-1m': { productId: 'chatgpt', name: 'ChatGPT Plus 1 个月', kind: 'cdk', label: '账号资料', duration: '1 个月' },
  // The 18-month row is retired supply: it stays so historical orders keep their
  // claim-link delivery, and the shop never renders it.
  'gemini-pro-18m': { productId: 'gemini', name: 'Gemini Pro 18 个月会员', kind: 'link', label: '领取链接', duration: '18 个月', legacy: true },
  'gemini-plus-6m': { productId: 'gemini', name: 'Gemini Plus 12 个月会员', kind: 'cdk', label: '账号资料', duration: '12 个月' },
  'duolingo-12m': { productId: 'duolingo', name: '多邻国 1 年会员', kind: 'cdk', label: '兑换 CDK', duration: '1 年' },
  'elevenlabs-creator-3m': { productId: 'elevenlabs', name: 'ElevenLabs Creator 3 个月', kind: 'cdk', label: '账号资料', duration: '3 个月' },
  'muse-account': { productId: 'muse', name: 'Muse AI 高级账号', kind: 'cdk', label: '账号资料', duration: '长期', legacy: true },
  'muse-1b': { productId: 'muse', name: 'Muse AI · 1B Tokens', kind: 'cdk', label: '账号资料', duration: '1B Tokens' },
  'muse-2b': { productId: 'muse', name: 'Muse AI · 2B Tokens', kind: 'cdk', label: '账号资料', duration: '2B Tokens' },
  'muse-31b': { productId: 'muse', name: 'Muse AI · 31B Tokens', kind: 'cdk', label: '账号资料', duration: '31B Tokens' },
  'muse-invite-assist': { productId: 'muse', name: 'Muse AI · 新用户邀请协助', kind: 'cdk', label: '邀请码与兑换说明', duration: '1 个邀请码', manual: true },
  'muse-boost-1b': { productId: 'muse', name: 'Muse AI · 1B Token 代充', kind: 'cdk', label: '代充结果', duration: '1B Token' },
  'muse-boost-5b': { productId: 'muse', name: 'Muse AI · 5B Token 代充', kind: 'cdk', label: '代充结果', duration: '5B Token' },
  'muse-boost-10b': { productId: 'muse', name: 'Muse AI · 10B Token 代充', kind: 'cdk', label: '代充结果', duration: '10B Token' },
  'muse-boost-30b': { productId: 'muse', name: 'Muse AI · 30B Token 代充', kind: 'cdk', label: '代充结果', duration: '30B Token' },
  // The supplier calls this an onboarding hand-off rather than an account, so
  // the label stays neutral: credentials and invite links both read correctly.
  'notion-business-3m': { productId: 'notion', name: 'Notion Business 3 个月', kind: 'cdk', label: '开通资料', duration: '3 个月' },
  // One manually delivered claim link: payment only reserves the order, staff
  // paste the link in the workspace. `manual` keeps the copy honest.
  'devin-max-1m': { productId: 'devin', name: 'Devin Max 1 个月', kind: 'link', label: '领取链接', duration: '1 个月', manual: true },
  'adobe-creative-cloud-1m': { productId: 'adobe', name: 'Adobe Creative Cloud 全家桶 1 个月', kind: 'cdk', label: '账号资料', duration: '1 个月', inventory: true },
} as const
export type EmailPlan = keyof typeof EMAIL_PRODUCTS
export const EMAIL_PRODUCT_IDS: ReadonlySet<string> = new Set(Object.values(EMAIL_PRODUCTS).map(product => product.productId))
export function emailProduct(plan: string) {
  if (Object.hasOwn(EMAIL_PRODUCTS, plan)) return EMAIL_PRODUCTS[plan as EmailPlan]
  const quantityB = museBoostQuantity(plan)
  if (quantityB !== null) return { productId: 'muse', name: `Muse AI · ${quantityB}B Token 代充`, kind: 'cdk' as const, label: '代充结果', duration: `${quantityB}B Token` }
  return null
}
export function productNameForPlan(plan: string) {
  return isXGiftPlan(plan) ? 'X Premium' : emailProduct(plan)?.name ?? (plan === 'codex-sms-once' ? 'Codex 接码' : 'ChatGPT')
}
export function productNameForId(id: string) {
  return ({ 'x-premium': 'X Premium', chatgpt: 'ChatGPT', 'codex-sms': 'Codex 接码', gemini: 'Gemini Plus', duolingo: '多邻国', gmail: 'Gmail 账号', elevenlabs: 'ElevenLabs', muse: 'Muse AI', notion: 'Notion', devin: 'Devin Max', adobe: 'Adobe Creative Cloud' } as Record<string, string>)[id] ?? id
}
// Manual plans are pasted by staff after payment; their copy must not promise
// automatic delivery. `manual` only exists on those entries.
export function isManualDelivery(plan: string) {
  const product = emailProduct(plan)
  return product !== null && 'manual' in product && product.manual === true
}
export function isInventoryPlan(plan: string) {
  const product = emailProduct(plan)
  return product !== null && 'inventory' in product && product.inventory === true
}
export type DeliverySummary = { automatic?: boolean; value?: string; instructions?: string; kind: 'link' | 'cdk'; status: 'waiting' | 'draft' | 'sending' | 'unknown' | 'sent'; sentAt: number | null }
export type AdminDelivery = DeliverySummary & { value: string; instructions: string; version: number; firstAttemptAt: number | null; providerId: string | null; preview: { subject: string; html: string; text: string } | null }
