import { ApiError, hash, type Env } from '../platform.ts'
import { boundedResponseText } from '../bounded-response.ts'

export const mappings = {
  'muse-1b': { maxVnd: 2500 },
  'muse-2b': { maxVnd: 3500 },
  'muse-31b': { maxVnd: 33000 },
} as const
export type MusePlan = keyof typeof mappings
export function boostQuantityFromPlan(plan: string): number | null {
  const match = /^muse-boost-([1-9]|[12][0-9]|30)b$/.exec(plan)
  return match ? Number(match[1]) : null
}
export const isMuseBoostPlan = (plan: string) => boostQuantityFromPlan(plan) !== null
export const isMuseSupplierPlan = (plan: string) => Object.hasOwn(mappings, plan) || isMuseBoostPlan(plan)
export function musePlanLimit(plan: string): { maxVnd: number; quantityB?: number } {
  const quantityB = boostQuantityFromPlan(plan)
  if (quantityB !== null) return { maxVnd: 1500 * quantityB, quantityB }
  const limit = (mappings as Record<string, { maxVnd: number }>)[plan]
  if (!limit) throw new ApiError('Muse 供应商商品映射缺失。', 503)
  return limit
}
export type Product = { id: string; name: string; group?: string; price: number; stock: number; format?: string; description?: string }
export type Catalog = { products: Product[]; usdt_rate: number }
export type SupplierOrder = { order_id: string; product_id?: string; product_name?: string; quantity: number; total_price: number; status: string; items?: string[]; items_count?: number; refunded?: number; wallet_balance?: number }
type PakaiRates = { idrPerUsd: number; tokenTiers: number[][]; museAccounts: Record<string, { priceIdr: number; stock: number }> }
type PakaiOrder = { invoiceCode: string; sku: string; productName: string; quantity: number; totalIdr: number; status: string; accounts?: Record<string, string>[]; deliveryContent?: string }
type PakaiBoost = { id?: string; jobId?: string; status: string; quantityB: number; reservedRp?: number; code: string; failureReason?: string | null }
const identifier = /^[A-Za-z0-9_-]{1,128}$/
export class MuseOutOfStock extends ApiError { constructor() { super('商品暂时缺货，请稍后再试。', 409) } }
export class MuseInsufficientBalance extends ApiError { constructor() { super('供应商钱包余额不足，请补充后再试。', 409) } }
export class MuseOrderNotFound extends ApiError { constructor() { super('供应商订单暂未找到。', 404) } }

export function configuration(env: Env) {
  let url: URL
  try { url = new URL(env.MUSE_SUPPLIER_API_BASE ?? '') } catch { throw new ApiError('Muse 供应商地址未配置。', 503) }
  const provider = env.MUSE_SUPPLIER_PROVIDER === 'pakai' ? 'pakai' : env.MUSE_SUPPLIER_PROVIDER === 'tunvnmmo' ? 'tunvnmmo' : 'legacy'
  if (url.protocol !== 'https:' || url.username || url.href.includes('@') || (provider === 'pakai' ? url.pathname !== '/api/v1' : url.pathname !== '' && url.pathname !== '/') || url.search || url.hash) throw new ApiError('Muse 供应商地址无效。', 503)
  if (!env.MUSE_SUPPLIER_API_KEY) throw new ApiError('Muse 供应商密钥未配置。', 503)
  let products: Record<string, string>
  try { products = JSON.parse(env.MUSE_SUPPLIER_PRODUCTS ?? '{}') as Record<string, string> } catch { throw new ApiError('Muse 供应商商品映射无效。', 503) }
  if (!products || typeof products !== 'object' || Array.isArray(products) || Object.keys(products).length === 0) throw new ApiError('Muse 供应商商品映射为空。', 503)
  for (const [local, upstream] of Object.entries(products)) if (!identifier.test(local) || typeof upstream !== 'string' || !identifier.test(upstream)) throw new ApiError('Muse 供应商商品映射无效。', 503)
  const vndPerUsd = Number(env.MUSE_SUPPLIER_VND_PER_USD)
  if ((provider === 'pakai' || provider === 'tunvnmmo') && (!Number.isSafeInteger(vndPerUsd) || vndPerUsd <= 0)) throw new ApiError('Muse 供应商记账汇率未配置。', 503)
  if (provider === 'pakai') {
    for (let quantityB = 1; quantityB <= 30; quantityB++) {
      const local = `muse-boost-${quantityB}b`
      if (!products[local]) products[local] = `BOOST_${quantityB}B`
    }
  }
  return { base: provider === 'pakai' ? url.origin + '/api/v1' : url.origin, products, provider, vndPerUsd }
}
export function resolveProduct(env: Env, local: string) {
  const config = configuration(env)
  if (config.provider === 'tunvnmmo') {
    const quantityB = boostQuantityFromPlan(local)
    if (quantityB === null) throw new ApiError('Muse 供应商商品映射缺失。', 503)
    return `BOOST_${quantityB}B`
  }
  const product = config.products[local]
  if (!product) throw new ApiError('Muse 供应商商品映射缺失。', 503)
  return product
}
export function rate(env: Env) {
  const value = Number(env.MUSE_SUPPLIER_CNY_PER_USD)
  if (!Number.isFinite(value) || value <= 0 || value > 100) throw new ApiError('Muse 采购记账汇率未配置。', 503)
  return value
}
export const credentialHash = (env: Env) => hash(env.MUSE_SUPPLIER_API_KEY ?? '')
export const purchaseReceipt = (id: string) => 'ms_' + id
export function localCostCeiling(vnd: number, vndPerUsd: number, cnyPerUsd: number) {
  if (!Number.isSafeInteger(vnd) || vnd <= 0 || !Number.isSafeInteger(vndPerUsd) || vndPerUsd <= 0 || !Number.isFinite(cnyPerUsd) || cnyPerUsd <= 0 || cnyPerUsd > 100) throw new ApiError('Muse 采购金额或汇率无效。', 502)
  return Math.ceil(vnd / vndPerUsd * cnyPerUsd * 100)
}
export function actualCost(vnd: number, vndPerUsd: number, cnyPerUsd: number) {
  if (!Number.isSafeInteger(vnd) || vnd <= 0 || !Number.isSafeInteger(vndPerUsd) || vndPerUsd <= 0 || !Number.isFinite(cnyPerUsd) || cnyPerUsd <= 0 || cnyPerUsd > 100) throw new ApiError('Muse 采购金额或汇率无效。', 502)
  const micros = Math.round(vnd / vndPerUsd * 1_000_000)
  if (!Number.isSafeInteger(micros) || micros <= 0) throw new ApiError('Muse 采购金额无效。', 502)
  return { micros, cents: Math.round(micros / 10_000), cost: Math.round(vnd / vndPerUsd * cnyPerUsd * 100) }
}
function pakaiResponseError(status: number, path: string) {
  if (status === 401) return new ApiError('Muse 供应商凭据已被拒绝。', 503)
  if (status === 402) return new MuseInsufficientBalance()
  if (status === 404) return path.startsWith('/orders/') ? new MuseOrderNotFound() : new MuseOutOfStock()
  if (status === 409) return new MuseOutOfStock()
  if (status === 422) return new ApiError('Muse 供应商拒绝了请求。', 502)
  return new ApiError('Muse 供应商结果暂未确认。', 503)
}
async function pakaiCall<T>(env: Env, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<T> {
  const { base } = configuration(env)
  let valid = false
  if (method === 'GET' && path === '/rates') valid = true
  else if (method === 'GET' && path === '/account/balance') valid = true
  else if (method === 'POST' && path === '/muse-tokens/boost') valid = true
  else if (method === 'POST' && path === '/muse-accounts/buy') valid = true
  else if (method === 'GET' && path === '/orders') valid = true
  else if (method === 'GET' && path.startsWith('/orders/') && identifier.test(path.slice('/orders/'.length))) valid = true
  if (!valid) throw new ApiError('Muse 供应商接口无效。', 502)
  try {
    const response = await fetch(base + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + env.MUSE_SUPPLIER_API_KEY, Accept: 'application/json', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    if (response.status >= 300 && response.status < 400) throw new Error('Redirect refused')
    const data = JSON.parse(await boundedResponseText(response)) as { ok?: boolean; data?: unknown; detail?: { code?: string; message?: string } }
    if (!response.ok || data?.ok !== true) throw pakaiResponseError(response.status, path)
    return data.data as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('Muse 供应商结果暂未确认。', 503)
  }
}
async function pakaiRates(env: Env) {
  const data = await pakaiCall<PakaiRates>(env, 'GET', '/rates')
  if (!data || !Number.isFinite(data.idrPerUsd) || data.idrPerUsd <= 0 || (!data.museAccounts && !Array.isArray(data.tokenTiers))) throw new ApiError('Muse 供应商费率异常。', 502)
  return data
}
function pakaiVnd(env: Env, amount: number, idrPerUsd: number) {
  const { vndPerUsd } = configuration(env)
  return Math.round(amount / idrPerUsd * vndPerUsd)
}
export function boostQuantity(product: string) {
  const match = /^BOOST_([1-9]|[12][0-9]|30)B$/.exec(product)
  if (!match) throw new ApiError('Muse 代充商品无效。', 502)
  return Number(match[1])
}
function boostUnitPrice(tiers: number[][], quantity: number) {
  for (const tier of tiers) {
    if (!Array.isArray(tier) || tier.length !== 3 || !tier.every(Number.isSafeInteger) || tier[0] < 1 || tier[1] < tier[0] || tier[2] <= 0) continue
    if (quantity >= tier[0] && quantity <= tier[1]) return tier[2]
  }
  throw new ApiError('Muse 代充费率暂不可用。', 502)
}
async function pakaiBoostView(env: Env, product: string, boost: PakaiBoost, reservedIdr?: number): Promise<SupplierOrder> {
  const quantity = boostQuantity(product)
  const id = boost.jobId || boost.id || ''
  if (boost.quantityB !== quantity || !/^[A-Za-z0-9]{6}$/.test(boost.code) || !identifier.test(id)) throw new ApiError('Muse 代充任务响应异常。', 502)
  const rates = await pakaiRates(env)
  const amount = reservedIdr && reservedIdr > 0 ? reservedIdr : boostUnitPrice(rates.tokenTiers, quantity) * quantity
  const status = ['done', 'completed', 'success'].includes(boost.status.toLowerCase()) ? 'completed' : ['failed', 'cancelled', 'canceled'].includes(boost.status.toLowerCase()) ? 'failed' : boost.status.toLowerCase() === 'refunded' ? 'refunded' : 'pending'
  const items = status === 'completed' ? [`Muse Token 代充完成\n邀请码：${boost.code}\n数量：${quantity}B\n任务号：${id}\n请登录 Muse 查看账户余额。`] : []
  return { order_id: id, product_id: product, product_name: 'Muse Token Boost', quantity, total_price: pakaiVnd(env, amount, rates.idrPerUsd), status, items, items_count: items.length }
}
type TunvnmmoBuffLine = { batch_id?: string; invite_code: string; quantity_b: number; sell_price_vnd: number; currency?: string; status: string; order_code?: string; completed_at?: string }
type TunvnmmoBuffBatch = { batch_id: string; sell_price_vnd?: number; orders: TunvnmmoBuffLine[]; is_done?: boolean }
async function tunvnmmoCall<T>(env: Env, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<T> {
  const { base } = configuration(env)
  let valid = false
  if (method === 'GET' && path === '/api/balance') valid = true
  else if (method === 'POST' && path === '/api/buff/order') valid = true
  else if (method === 'GET' && path.startsWith('/api/buff/status?batch_id=')) valid = true
  else if (method === 'GET' && (path === '/api/buff/orders' || path.startsWith('/api/buff/orders?limit='))) valid = true
  if (!valid) throw new ApiError('Muse 供应商接口无效。', 502)
  try {
    const response = await fetch(base + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(20000),
      headers: { 'X-API-Key': env.MUSE_SUPPLIER_API_KEY!, Accept: 'application/json', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    if (response.status >= 300 && response.status < 400) throw new Error('Redirect refused')
    const data = JSON.parse(await boundedResponseText(response)) as { success?: boolean; error?: string }
    if (!response.ok || data?.success !== true) {
      if (response.status === 401 || response.status === 403) throw new ApiError('Muse 供应商凭据已被拒绝。', 503)
      throw new ApiError('Muse 供应商结果暂未确认。', 503)
    }
    return data as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('Muse 供应商结果暂未确认。', 503)
  }
}
function tunvnmmoStatus(status: string) {
  const lower = status.toLowerCase()
  if (['done', 'completed', 'success'].includes(lower)) return 'completed'
  if (['failed', 'cancelled', 'canceled'].includes(lower)) return 'failed'
  if (lower === 'refunded') return 'refunded'
  return 'pending'
}
function tunvnmmoOrderView(product: string, batchId: string, line: TunvnmmoBuffLine): SupplierOrder {
  const quantity = boostQuantity(product)
  if (!line || line.quantity_b !== quantity || !identifier.test(batchId)) throw new ApiError('Muse 代充任务响应异常。', 502)
  const status = tunvnmmoStatus(line.status)
  const items = status === 'completed' ? [`Muse Token 代充完成\n邀请码：${line.invite_code}\n数量：${quantity}B\n任务号：${batchId}\n请登录 Muse 查看账户余额。`] : []
  return { order_id: batchId, product_id: product, product_name: 'Muse Token Boost', quantity, total_price: line.sell_price_vnd, status, items, items_count: items.length }
}
function responseError(status: number, path: string) {
  if (status === 401) return new ApiError('Muse 供应商凭据已被拒绝。', 503)
  if (status === 402) return new MuseInsufficientBalance()
  if (status === 404) return path.startsWith('/api/orders/') ? new MuseOrderNotFound() : new MuseOutOfStock()
  if (status === 409) return new MuseOutOfStock()
  if (status === 422) return new ApiError('Muse 供应商拒绝了请求。', 502)
  return new ApiError('Muse 供应商结果暂未确认。', 503)
}
export async function call<T>(env: Env, method: 'GET' | 'POST', path: string, payload?: unknown): Promise<T> {
  const { base } = configuration(env)
  let valid = false
  if (method === 'GET' && path === '/api/products') valid = true
  else if (method === 'GET' && path.startsWith('/api/products/') && identifier.test(path.slice('/api/products/'.length))) valid = true
  else if (method === 'POST' && path === '/api/orders') valid = true
  else if (method === 'GET' && path === '/api/orders') valid = true
  else if (method === 'GET' && /^\/api\/orders\?limit=[1-9][0-9]{0,2}$/.test(path) && Number(path.split('=')[1]) <= 100) valid = true
  else if (method === 'GET' && path.startsWith('/api/orders/') && identifier.test(path.slice('/api/orders/'.length))) valid = true
  else if (method === 'POST' && path === '/api/wallet/balance') valid = true
  if (!valid) throw new ApiError('Muse 供应商接口无效。', 502)
  try {
    const response = await fetch(base + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(15000),
      headers: { 'X-API-Key': env.MUSE_SUPPLIER_API_KEY!, Accept: 'application/json', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    })
    if (response.status >= 300 && response.status < 400) throw new Error('Redirect refused')
    const data = JSON.parse(await boundedResponseText(response)) as Record<string, unknown>
    if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.success !== 'boolean') throw new Error('Invalid supplier response')
    if (!response.ok || !data.success) throw responseError(response.status, path)
    return data as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('Muse 供应商结果暂未确认。', 503)
  }
}
export async function products(env: Env) {
  const config = configuration(env)
  if (config.provider === 'tunvnmmo') {
    const out: Product[] = []
    for (let quantityB = 1; quantityB <= 30; quantityB++) {
      out.push({ id: `BOOST_${quantityB}B`, name: 'Muse Token Boost', price: quantityB === 30 ? 22500 : 990 * quantityB, stock: 1000000, format: 'text' })
    }
    return { products: out, usdt_rate: config.vndPerUsd }
  }
  if (config.provider === 'pakai') {
    const rates = await pakaiRates(env), out: Product[] = []
    for (const upstream of Object.values(config.products)) {
      if (upstream.startsWith('BOOST_')) {
        const quantity = boostQuantity(upstream), price = boostUnitPrice(rates.tokenTiers, quantity) * quantity
        out.push({ id: upstream, name: 'Muse Token Boost', price: pakaiVnd(env, price, rates.idrPerUsd), stock: 1000000, format: 'text' })
      } else {
        const item = rates.museAccounts?.[upstream]
        if (item) out.push({ id: upstream, name: 'Muse AI ' + upstream, price: pakaiVnd(env, item.priceIdr, rates.idrPerUsd), stock: item.stock, format: 'text' })
      }
    }
    if (!out.length) throw new ApiError('Muse 供应商商品暂不可用。', 502)
    return { products: out, usdt_rate: config.vndPerUsd }
  }
  const data = await call<Catalog>(env, 'GET', '/api/products')
  if (!Array.isArray(data.products) || !Number.isSafeInteger(data.usdt_rate) || data.usdt_rate <= 0) throw new ApiError('Muse 供应商商品列表异常。', 502)
  return data
}
export async function balance(env: Env) {
  if (configuration(env).provider === 'tunvnmmo') {
    const data = await tunvnmmoCall<{ balance_vnd: number; balance_usdt: number; usdt_vnd: number }>(env, 'GET', '/api/balance')
    if (!Number.isSafeInteger(data.balance_vnd) || data.balance_vnd < 0 || !Number.isFinite(data.balance_usdt) || data.balance_usdt < 0 || !Number.isFinite(data.usdt_vnd) || data.usdt_vnd <= 0) throw new ApiError('Muse 供应商余额异常。', 502)
    return data.balance_vnd + Math.round(data.balance_usdt * data.usdt_vnd)
  }
  if (configuration(env).provider === 'pakai') {
    const rates = await pakaiRates(env)
    const data = await pakaiCall<{ availableRp: number }>(env, 'GET', '/account/balance')
    if (!Number.isSafeInteger(data.availableRp) || data.availableRp < 0) throw new ApiError('Muse 供应商余额异常。', 502)
    return pakaiVnd(env, data.availableRp, rates.idrPerUsd)
  }
  const data = await call<{ balance: number }>(env, 'POST', '/api/wallet/balance')
  if (!Number.isSafeInteger(data.balance) || data.balance < 0) throw new ApiError('Muse 供应商余额异常。', 502)
  return data.balance
}
export async function create(env: Env, product: string, quantity: number) {
  if (!identifier.test(product) || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000) throw new ApiError('Muse 采购请求无效。', 502)
  if (configuration(env).provider === 'pakai') {
    const data = await pakaiCall<{ order: PakaiOrder }>(env, 'POST', '/muse-accounts/buy', { productSku: product, quantity, idempotencyKey: 'pakai-' + crypto.randomUUID() })
    const order = data.order
    if (!order || !identifier.test(order.invoiceCode)) throw new ApiError('Muse 采购编号待核对。', 502)
    const rates = await pakaiRates(env), status = ['DELIVERED', 'COMPLETED', 'DONE'].includes(order.status.toUpperCase()) ? 'completed' : ['FAILED', 'CANCELLED', 'CANCELED'].includes(order.status.toUpperCase()) ? 'failed' : order.status.toUpperCase() === 'REFUNDED' ? 'refunded' : 'pending'
    const value = order.deliveryContent?.trim() || (order.accounts?.length === 1 ? [order.accounts[0].email, order.accounts[0]['pass' + 'word'], order.accounts[0].webmailUrl].filter(Boolean).join('\n') : '')
    const items = value && order.accounts?.length === 1 ? [value] : []
    return { order_id: order.invoiceCode, product_id: order.sku, product_name: order.productName, quantity: order.quantity, total_price: pakaiVnd(env, order.totalIdr, rates.idrPerUsd), status, items, items_count: order.accounts?.length ?? 0 }
  }
  return call<SupplierOrder>(env, 'POST', '/api/orders', { product_id: product, quantity })
}
export async function createBoost(env: Env, product: string, quantity: number, code: string, idempotencyKey: string) {
  const config = configuration(env)
  if (boostQuantity(product) !== quantity || !/^[A-Za-z0-9]{6}$/.test(code) || idempotencyKey.length < 8 || idempotencyKey.length > 128) throw new ApiError('Muse 代充请求无效。', 502)
  if (config.provider === 'tunvnmmo') {
    const data = await tunvnmmoCall<TunvnmmoBuffBatch>(env, 'POST', '/api/buff/order', { orders_text: `${code} ${quantity}`, currency: 'usdt' })
    if (!identifier.test(data.batch_id) || !Array.isArray(data.orders) || data.orders.length !== 1) throw new ApiError('Muse 代充任务异常。', 502)
    return tunvnmmoOrderView(product, data.batch_id, data.orders[0])
  }
  if (config.provider !== 'pakai') throw new ApiError('Muse 代充请求无效。', 502)
  const data = await pakaiCall<{ boost: PakaiBoost }>(env, 'POST', '/muse-tokens/boost', { code, quantityB: quantity, idempotencyKey })
  return pakaiBoostView(env, product, data.boost, data.boost.reservedRp)
}
export async function order(env: Env, id: string) {
  if (!identifier.test(id)) throw new ApiError('Muse 供应商单号无效。', 502)
  if (configuration(env).provider === 'tunvnmmo') {
    const data = await tunvnmmoCall<TunvnmmoBuffBatch>(env, 'GET', '/api/buff/status?batch_id=' + encodeURIComponent(id))
    if (!Array.isArray(data.orders) || data.orders.length !== 1) throw new ApiError('Muse 代充任务异常。', 502)
    const line = data.orders[0]
    return tunvnmmoOrderView(`BOOST_${line.quantity_b}B`, id, line)
  }
  if (configuration(env).provider === 'pakai') {
    const data = await pakaiCall<{ kind?: string; order?: PakaiOrder; boost?: PakaiBoost }>(env, 'GET', '/orders/' + encodeURIComponent(id))
    if (data.kind === 'MUSE_TOKEN' || data.boost) {
      if (!data.boost) throw new ApiError('Muse 代充任务异常。', 502)
      return pakaiBoostView(env, 'BOOST_' + data.boost.quantityB + 'B', data.boost)
    }
    if (!data.order) throw new ApiError('Muse 供应商订单异常。', 502)
    const row = data.order, rates = await pakaiRates(env)
    const status = ['DELIVERED', 'COMPLETED', 'DONE'].includes(row.status.toUpperCase()) ? 'completed' : ['FAILED', 'CANCELLED', 'CANCELED'].includes(row.status.toUpperCase()) ? 'failed' : row.status.toUpperCase() === 'REFUNDED' ? 'refunded' : 'pending'
    const value = row.deliveryContent?.trim() || (row.accounts?.length === 1 ? [row.accounts[0].email, row.accounts[0]['pass' + 'word'], row.accounts[0].webmailUrl].filter(Boolean).join('\n') : '')
    const items = value && row.accounts?.length === 1 ? [value] : []
    return { order_id: row.invoiceCode, product_id: row.sku, product_name: row.productName, quantity: row.quantity, total_price: pakaiVnd(env, row.totalIdr, rates.idrPerUsd), status, items, items_count: row.accounts?.length ?? 0 }
  }
  const data = await call<{ order: SupplierOrder }>(env, 'GET', '/api/orders/' + encodeURIComponent(id))
  if (!data.order) throw new ApiError('Muse 供应商订单异常。', 502)
  return data.order
}
export async function recentOrders(env: Env, limit = 20) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ApiError('Muse 供应商历史查询参数无效。', 502)
  if (configuration(env).provider === 'tunvnmmo') {
    const data = await tunvnmmoCall<{ orders?: TunvnmmoBuffLine[] }>(env, 'GET', `/api/buff/orders?limit=${limit}`)
    if (!Array.isArray(data.orders)) throw new ApiError('Muse 供应商订单历史异常。', 502)
    return data.orders.slice(0, limit).map(line => tunvnmmoOrderView(`BOOST_${line.quantity_b}B`, line.batch_id || '', line))
  }
  if (configuration(env).provider === 'pakai') {
    const data = await pakaiCall<{ orders?: PakaiOrder[]; boosts?: PakaiBoost[] }>(env, 'GET', '/orders')
    if (!Array.isArray(data.orders) && !Array.isArray(data.boosts)) throw new ApiError('Muse 供应商订单历史异常。', 502)
    const out: SupplierOrder[] = []
    for (const row of data.orders ?? []) out.push(await order(env, row.invoiceCode))
    for (const boost of data.boosts ?? []) out.push(await pakaiBoostView(env, 'BOOST_' + boost.quantityB + 'B', boost))
    return out.slice(0, limit)
  }
  const data = await call<{ orders: SupplierOrder[] }>(env, 'GET', `/api/orders?limit=${limit}`)
  if (!Array.isArray(data.orders)) throw new ApiError('Muse 供应商订单历史异常。', 502)
  return data.orders
}
export function validateMuseValue(input: unknown) {
  if (typeof input !== 'string' || !input.trim() || input.length > 8192 || Array.from(input).some(char => (char.charCodeAt(0) < 32 && ![9, 10, 13].includes(char.charCodeAt(0))) || char.charCodeAt(0) === 127)) throw new ApiError('Muse 发货内容无效。', 502)
  return input.trim()
}
export function validateProduct(list: Product[], id: string, ceiling: number) {
  const product = list.find(p => p.id === id)
  if (!product || !Number.isSafeInteger(product.stock) || product.stock < 1) throw new MuseOutOfStock()
  if (typeof product.name !== 'string' || !product.name || !Number.isSafeInteger(product.price) || product.price <= 0 || !(product.name + ' ' + (product.group ?? '')).toUpperCase().includes('MUSE') || (product.format !== undefined && product.format !== '' && product.format !== 'text')) throw new ApiError('Muse 供应商商品或交付格式已变化。', 502)
  if (product.price > ceiling) throw new ApiError('Muse 采购价格已调整，暂停接单。', 409)
  return product
}
