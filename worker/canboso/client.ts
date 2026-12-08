import { ApiError, hash, type Env } from '../platform.ts'
import { boundedResponseText } from '../bounded-response.ts'

export const mappings = { 'chatgpt-plus-1m': { productId: '6b12e18ba66bb00aee45a665', maxUsdCents: 900, account: 'key4' } } as const
export type CanbosoPlan = keyof typeof mappings
export const isCanbosoPlan = (plan: string): plan is CanbosoPlan => Object.hasOwn(mappings, plan)
export type Product = { productId: string; name: string; productType: string; price: { amount: number; currency: string }; availability?: { available?: number | null } }
export type Account = { user?: string; password?: string; verifyEmail?: string; expiryText?: string; otherInfo?: string }
export type SupplierOrder = { orderCode?: string; status?: string; productId?: string; quantity?: number; delivery?: { accounts?: Account[] }; payment?: { amount?: number; currency?: string } }
export const USD_MICROS_PER_CENT = 10_000
export class CanbosoBalance extends ApiError { constructor() { super('供应商钱包余额不足。', 409) } }
export class CanbosoInventory extends ApiError { constructor() { super('供应商库存不足。', 409) } }
export class CanbosoRejected extends ApiError { constructor() { super('供应商拒绝了采购。', 409) } }

export function configuration(env: Env) {
  let url: URL
  try { url = new URL(env.CANBOSO_API_BASE ?? '') } catch { throw new ApiError('自动发货供应商配置无效。', 503) }
  const key = env.CANBOSO_KEY4_API_KEY ?? ''
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/^tgb_[A-Za-z0-9]{16,96}$/.test(key)) throw new ApiError('自动发货供应商配置无效。', 503)
  return { base: url.origin, key }
}
export const configured = (env: Env) => { try { configuration(env); return true } catch { return false } }
export const credentialHash = (env: Env) => hash(configuration(env).key)
export function rate(env: Env) {
  const value = Number(env.CANBOSO_CNY_PER_USD)
  if (!Number.isFinite(value) || value <= 0 || value > 100) throw new ApiError('采购记账汇率未配置。', 503)
  return value
}
export function usdMicros(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || !Number.isSafeInteger(Math.round(value * 1_000_000)) || Math.abs(value * 1_000_000 - Math.round(value * 1_000_000)) > 0.000001) throw new ApiError('供应商金额格式异常。', 502)
  return Math.round(value * 1_000_000)
}
export function purchaseReceipt(id: string) {
  if (!/^[A-Za-z0-9_-]{1,124}$/.test(id)) throw new ApiError('采购编号格式无效。', 409)
  return 'cbx_' + id
}
async function call<T>(env: Env, path: string, receipt?: string, payload?: string): Promise<T> {
  const { base, key } = configuration(env)
  try {
    const response = await fetch(base + path, { method: payload ? 'POST' : 'GET', redirect: 'manual', headers: { 'x-buyer-key': key, Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json', 'Idempotency-Key': receipt! } : {}) }, body: payload, signal: AbortSignal.timeout(25000) })
    const data = JSON.parse(await boundedResponseText(response, 4 * 1024 * 1024)) as Record<string, unknown>
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid supplier response')
    if (!response.ok) {
      const message = typeof data.message === 'string' ? data.message : ''
      if (response.status === 409) throw new CanbosoInventory()
      if (response.status === 404) throw new CanbosoRejected()
      if (response.status === 400) {
        if (data.payment || /余额|balance/i.test(message)) throw new CanbosoBalance()
        throw new CanbosoRejected()
      }
      throw new Error('Supplier unavailable')
    }
    return data as T
  } catch (error) {
    if (error instanceof CanbosoBalance || error instanceof CanbosoInventory || error instanceof CanbosoRejected) throw error
    throw new ApiError('供应商结果暂未确认，系统会继续核对原采购单。', 503)
  }
}
export async function products(env: Env) {
  const data = await call<{ success?: boolean; products?: Product[] }>(env, '/api/v2/telegram-buyer/products')
  if (data.success !== true || !Array.isArray(data.products)) throw new ApiError('供应商商品列表异常。', 502)
  return data.products
}
export function validateProduct(list: Product[], id: string, ceiling: number) {
  const product = list.find(item => item.productId === id)
  if (!product || typeof product.name !== 'string' || !(product.availability?.available ?? 0) || product.price?.currency !== 'USD' || usdMicros(product.price.amount) <= 0 || usdMicros(product.price.amount) > ceiling * USD_MICROS_PER_CENT) throw new ApiError('商品暂时缺货或采购价格已变化，请稍后再试。', 409)
  return product
}
export async function purchase(env: Env, product: string, receipt: string) {
  const { key } = configuration(env)
  const data = await call<{ success?: boolean; order?: SupplierOrder }>(env, '/api/v2/telegram-buyer/purchase', receipt, JSON.stringify({ key, product_id: product, quantity: 1 }))
  if (data.success !== true || typeof data.order?.orderCode !== 'string' || !/^[A-Za-z0-9_-]{4,64}$/.test(data.order.orderCode)) throw new ApiError('供应商采购响应异常。', 502)
  return data.order
}
export async function order(env: Env, code: string) {
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(code)) throw new ApiError('供应商订单编号无效。', 409)
  const data = await call<{ success?: boolean; orders?: SupplierOrder[] }>(env, '/api/v2/telegram-buyer/orders?orderCode=' + encodeURIComponent(code))
  const found = data.success === true && Array.isArray(data.orders) ? data.orders.find(item => item.orderCode === code) : undefined
  if (!found) throw new CanbosoRejected()
  return found
}
export function deliveryValue(account: Account) {
  const fields = [account.user, account.password, account.verifyEmail, account.expiryText].map(value => value ?? '')
  if (!account.user?.trim() || fields.some(value => Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127))) throw new ApiError('供应商交付内容异常。', 502)
  const parts = [account.user.trim()]
  if (account.password?.trim()) parts.push('密码：' + account.password.trim())
  if (account.verifyEmail?.trim()) parts.push('2FA 密钥：' + account.verifyEmail.trim())
  if (account.expiryText?.trim()) parts.push('到期：' + account.expiryText.trim())
  const value = parts.join('  ')
  if (value.length > 500) throw new ApiError('供应商交付内容过长。', 502)
  return value
}
