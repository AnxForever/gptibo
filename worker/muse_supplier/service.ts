import { ApiError, json, type Env, type Statement } from '../platform.ts'
import { getOrder, type Order } from '../order-state.ts'
import { emailCheckoutEnabled, sendSavedDelivery } from '../email-delivery.ts'
import { emailProduct } from '../../shared/email-products.ts'
import { membershipDeliveryMessage } from '../email.ts'
import { MuseInsufficientBalance, MuseOrderNotFound, MuseOutOfStock, actualCost, balance, boostQuantity, configuration, create, createBoost, credentialHash, isMuseBoostPlan, isMuseSupplierPlan, localCostCeiling, mappings, order as supplierOrder, products, purchaseReceipt, rate, recentOrders, resolveProduct, validateMuseValue, validateProduct, type SupplierOrder } from './client.ts'

type Purchase = { order_id: string; product_id: string; credential_hash: string; api_base: string; request_key: string; request_body: string; max_vnd: number; cny_per_usd: number; vnd_per_usd: number; instructions: string; state: string; supplier_order: string | null; actual_vnd: number | null; actual_usd_cents: number | null; actual_usd_micros: number | null; actual_cost_cents: number | null; value: string | null; attempted_at: number | null; lease_token: string | null; lease_until: number; next_check_at: number; updated_at: number }
type Snapshot = { productId: string; fingerprint: string; base: string; ceiling: number; fx: number; vndPerUsd: number; instructions: string; requestBody: Record<string, unknown> }
const find = (env: Env, id: string) => env.INTEREST_DB.prepare('SELECT * FROM muse_supplier_orders WHERE order_id=?').bind(id).first<Purchase>()
const eligibility = "mode='live' AND is_test=0 AND payment_status='paid' AND refund_hold=0 AND refunded_cents=0 AND redemption_blocked=0 AND status IN ('session','processing')"
export function museSupplierCheckoutEnabled(env: Env) {
  try { configuration(env); return env.MUSE_SUPPLIER_CHECKOUT_ENABLED === 'true' && rate(env) > 0 && emailCheckoutEnabled(env) } catch { return false }
}
const minMarginCents = 10
export async function museSupplierSnapshot(env: Env, plan: string, sale: number, supply: number | undefined, instructions: string, inviteCode = ''): Promise<Snapshot> {
  if (!isMuseSupplierPlan(plan) || !museSupplierCheckoutEnabled(env)) throw new ApiError('该商品自动发货暂未开放。', 409)
  if (isMuseBoostPlan(plan) && !/^[A-Za-z0-9]{6}$/.test(inviteCode)) throw new ApiError('请填写本人 Muse 账户的 6 位邀请码，仅包含字母和数字。', 400)
  const mapping = mappings[plan], fx = rate(env), productId = resolveProduct(env, plan), catalog = await products(env)
  validateProduct(catalog.products, productId, mapping.maxVnd)
  const product = catalog.products.find(item => item.id === productId)!
  const cost = localCostCeiling(product.price, catalog.usdt_rate, fx)
  if (cost + minMarginCents > sale || (supply !== undefined && (cost >= supply || supply > sale))) throw new ApiError('采购成本与售价不匹配。', 409)
  const requestBody = isMuseBoostPlan(plan) ? { code: inviteCode, quantityB: (mappings[plan] as { quantityB: number }).quantityB, idempotencyKey: 'pakai-boost-' + crypto.randomUUID() } : { product_id: productId, quantity: 1 }
  return { productId, fingerprint: await credentialHash(env), base: configuration(env).base, ceiling: mapping.maxVnd, fx, vndPerUsd: catalog.usdt_rate, instructions, requestBody }
}
export async function museSupplierPreflight(env: Env, plan: string) {
  if (!isMuseSupplierPlan(plan) || !museSupplierCheckoutEnabled(env)) throw new ApiError('Muse 自动发货未配置。', 409)
  const row = await env.INTEREST_DB.prepare('SELECT price_cents,enabled FROM catalog_plans WHERE id=?').bind(plan).first<{ price_cents: number; enabled: number }>()
  if (!row) throw new ApiError('套餐不存在。', 404)
  const mapping = mappings[plan], fx = rate(env), productId = resolveProduct(env, plan), catalog = await products(env)
  const product = validateProduct(catalog.products, productId, mapping.maxVnd)
  const cost = localCostCeiling(product.price, catalog.usdt_rate, fx)
  const wallet = await balance(env)
  const margin = row.price_cents - cost
  const eligible = Boolean(row.enabled) && wallet >= product.price && margin >= minMarginCents
  let reason = '可售'
  if (!row.enabled) reason = '套餐未启用'
  else if (wallet < product.price) reason = '供应商余额不足'
  else if (margin < minMarginCents) reason = '毛利不足，已暂停接单'
  return { plan, saleCents: row.price_cents, costCents: cost, marginCents: margin, minMarginCents, stock: product.stock, balanceVnd: wallet, eligible, reason }
}
export function museSupplierSnapshotStatement(env: Env, id: string, s: Snapshot): Statement {
  return env.INTEREST_DB.prepare('INSERT INTO muse_supplier_orders(order_id,product_id,credential_hash,api_base,request_key,request_body,max_vnd,cny_per_usd,vnd_per_usd,instructions,updated_at) SELECT id,?,?,?,?,?,?,?,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING')
    .bind(s.productId, s.fingerprint, s.base, purchaseReceipt(id), JSON.stringify(s.requestBody), s.ceiling, s.fx, s.vndPerUsd, s.instructions, Date.now(), id)
}
async function prepareDelivery(env: Env, row: Purchase, lease: string) {
  if (!row.value || !env.RESEND_FROM) return
  const order = await getOrder(env, row.order_id), product = emailProduct(order.plan)!
  const message = JSON.stringify({ from: env.RESEND_FROM, to: [order.customer_email], ...membershipDeliveryMessage(product.kind, order.id, row.value, row.instructions, order.plan) })
  const event = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare(`INSERT INTO email_deliveries(order_id,kind,value,instructions,mail_body,request_key,created_at,updated_at) SELECT id,?,?,?,?,?,?,? FROM orders WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM muse_supplier_orders n WHERE n.order_id=orders.id AND n.state='purchased' AND n.lease_token=?) ON CONFLICT DO NOTHING`).bind(product.kind, row.value, row.instructions, message, crypto.randomUUID(), now, now, order.id, lease),
    env.INTEREST_DB.prepare(`UPDATE orders SET status='processing',updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=orders.id) AND NOT EXISTS(SELECT 1 FROM order_events e WHERE e.order_id=orders.id AND e.action='muse_supplier-delivered')`).bind(now, event, order.id),
    env.INTEREST_DB.prepare("UPDATE catalog_plans SET stock=stock-1 WHERE id=(SELECT plan FROM orders WHERE id=?) AND stock>0 AND EXISTS(SELECT 1 FROM orders WHERE id=? AND last_event_id=?)").bind(order.id, order.id, event),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','muse_supplier-delivered','processing',status,'采购已核验，账号资料已交付订单页，准备邮件发货',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, now, order.id, event),
  ])
  await sendSavedDelivery(env, await getOrder(env, order.id))
}
async function deferPurchase(env: Env, row: Purchase, lease: string, delay = 30000) {
  await env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='pending',next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(Date.now() + delay, Date.now(), row.order_id, lease).run()
}
async function rejectPurchase(env: Env, row: Purchase, lease: string) {
  const event = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='rejected',updated_at=? WHERE order_id=? AND lease_token=?").bind(now, row.order_id, lease),
    env.INTEREST_DB.prepare(`UPDATE orders SET status='failed',updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM muse_supplier_orders n WHERE n.order_id=orders.id AND n.lease_token=? AND n.state='rejected')`).bind(now, event, row.order_id, lease),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','muse_supplier-purchase-rejected','processing',status,'供应商确认采购失败或已退款，请通过原订单处理客户售后',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, now, row.order_id, event),
  ])
}
async function settle(env: Env, row: Purchase, lease: string, result: SupplierOrder) {
  const expectedQuantity = row.product_id.startsWith('BOOST_') ? boostQuantity(row.product_id) : 1
  if (!result || result.order_id !== row.supplier_order || (result.product_id !== undefined && result.product_id !== row.product_id) || result.quantity !== expectedQuantity || !Number.isSafeInteger(result.total_price) || result.total_price <= 0 || result.total_price > row.max_vnd) throw new ApiError('Muse 原采购订单信息待核对。', 409)
  if (result.status === 'pending') { await deferPurchase(env, row, lease); return }
  if (result.status === 'failed' || result.status === 'refunded' || result.status === 'cancelled') { await rejectPurchase(env, row, lease); return }
  if (result.status !== 'completed') throw new ApiError('Muse 供应商订单状态待核对。', 409)
  const items = result.items ?? []
  if (items.length !== 1 || (result.items_count !== undefined && result.items_count !== 1) || (result.refunded !== undefined && result.refunded !== 0)) throw new ApiError('Muse 采购数量或退款信息待核对。', 409)
  const value = validateMuseValue(items[0]), cost = actualCost(result.total_price, row.vnd_per_usd, row.cny_per_usd)
  await env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='purchased',actual_vnd=?,actual_usd_micros=?,actual_usd_cents=?,actual_cost_cents=?,value=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(result.total_price, cost.micros, cost.cents, cost.cost, value, Date.now(), row.order_id, lease).run()
  await prepareDelivery(env, (await find(env, row.order_id))!, lease)
}
export async function fulfillMuseSupplier(env: Env, id: string) {
  let row = await find(env, id)
  if (!row || row.state === 'rejected' || row.next_check_at > Date.now()) return
  const first = row.attempted_at === null
  if (first && !museSupplierCheckoutEnabled(env)) return
  const config = configuration(env)
  if (row.credential_hash !== await credentialHash(env) || row.api_base !== config.base) throw new ApiError('Muse 采购凭据或地址已变化，请恢复原配置核对原单。', 409)
  const lease = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.prepare(`UPDATE muse_supplier_orders SET lease_token=?,lease_until=?,updated_at=? WHERE order_id=? AND lease_until<=? AND EXISTS(SELECT 1 FROM orders WHERE id=muse_supplier_orders.order_id AND ${eligibility})`).bind(lease, now + 90000, now, id, now).run()
  row = (await find(env, id))!
  if (row.lease_token !== lease) return
  try {
    if (row.state === 'purchased') { await prepareDelivery(env, row, lease); return }
    if (first) {
      const catalog = await products(env)
      validateProduct(catalog.products, row.product_id, row.max_vnd)
      if (await balance(env) < row.max_vnd) throw new MuseInsufficientBalance()
      const event = crypto.randomUUID(), attempted = Date.now()
      await env.INTEREST_DB.batch([
        env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='creating',attempted_at=?,updated_at=? WHERE order_id=? AND lease_token=? AND attempted_at IS NULL AND lease_until>?").bind(attempted, attempted, id, lease, attempted),
        env.INTEREST_DB.prepare(`UPDATE orders SET status='processing',started_at=COALESCE(started_at,?),updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM muse_supplier_orders n WHERE n.order_id=orders.id AND n.lease_token=? AND n.attempted_at=?)`).bind(attempted, attempted, event, id, lease, attempted),
        env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','muse_supplier-purchase-start','session',status,'付款已确认，开始自动采购',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, attempted, id, event),
      ])
      row = (await find(env, id))!
      if (row.lease_token !== lease || row.attempted_at !== attempted || row.state !== 'creating') return
    }
    if (!row.supplier_order) {
      // The upstream has no idempotency key or client reference. A lost create
      // response is never replayed; an administrator must attach a verified ID.
      if (!first) {
        await env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='unknown',next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=? AND supplier_order IS NULL").bind(Date.now() + 60000, Date.now(), id, lease).run()
        return
      }
      let created: SupplierOrder
      if (row.product_id.startsWith('BOOST_')) {
        const request = JSON.parse(row.request_body) as { code?: string; quantityB?: number; idempotencyKey?: string }
        if (typeof request.code !== 'string' || typeof request.quantityB !== 'number' || typeof request.idempotencyKey !== 'string') throw new ApiError('Muse 代充请求快照无效。', 502)
        created = await createBoost(env, row.product_id, request.quantityB, request.code, request.idempotencyKey)
        await env.INTEREST_DB.prepare('UPDATE muse_supplier_orders SET actual_vnd=? WHERE order_id=? AND lease_token=?').bind(created.total_price, id, lease).run()
      } else {
        created = await create(env, row.product_id, 1)
      }
      if (typeof created.order_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(created.order_id)) throw new ApiError('Muse 原采购编号待核对。', 502)
      await env.INTEREST_DB.prepare('UPDATE muse_supplier_orders SET supplier_order=? WHERE order_id=? AND lease_token=?').bind(created.order_id, id, lease).run()
      row = (await find(env, id))!
      await settle(env, row, lease, created)
      return
    }
    let result: SupplierOrder
    try { result = await supplierOrder(env, row.supplier_order) }
    catch (error) {
      if (error instanceof MuseOrderNotFound) { await deferPurchase(env, row, lease); return }
      throw error
    }
    if (row.product_id.startsWith('BOOST_') && row.actual_vnd) result.total_price = row.actual_vnd
    await settle(env, row, lease, result)
  } catch (error) {
    if (first && !row.supplier_order && (error instanceof MuseInsufficientBalance || error instanceof MuseOutOfStock)) {
      await env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='prepared',attempted_at=NULL,next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=? AND supplier_order IS NULL AND value IS NULL").bind(Date.now() + 60000, Date.now(), id, lease).run()
    } else {
      await env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state=CASE WHEN state='creating' THEN 'unknown' ELSE state END,next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(Date.now() + 60000, Date.now(), id, lease).run()
    }
    throw error
  } finally { await env.INTEREST_DB.prepare('UPDATE muse_supplier_orders SET lease_until=0 WHERE order_id=? AND lease_token=?').bind(id, lease).run() }
}
export async function reconcileMuseSupplier(env: Env) {
  const rows = (await env.INTEREST_DB.prepare(`SELECT n.order_id FROM muse_supplier_orders n JOIN orders o ON o.id=n.order_id WHERE n.state<>'rejected' AND n.next_check_at<=? AND n.lease_until<=? AND (n.attempted_at IS NULL OR n.supplier_order IS NOT NULL) AND o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 AND o.status IN ('session','processing') ORDER BY n.updated_at LIMIT 10`).bind(Date.now(), Date.now()).all<{ order_id: string }>()).results
  for (const row of rows) { try { await fulfillMuseSupplier(env, row.order_id) } catch { /* Keep the original purchase; never blind-replay a non-idempotent create. */ } }
}
export async function museSupplierAdmin(env: Env, id: string) {
  const row = await find(env, id)
  let recent: { orderId: string; productName?: string; quantity: number; totalVnd: number; status: string }[] = []
  if (row && row.state === 'unknown' && !row.supplier_order) {
    try {
      const rows = await recentOrders(env, 20)
      recent = rows.filter(r => typeof r.order_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(r.order_id)).map(r => ({ orderId: r.order_id, productName: r.product_name, quantity: r.quantity, totalVnd: r.total_price, status: r.status }))
    } catch { /* Admin can still inspect the supplier backend directly. */ }
  }
  return json({ purchase: row ? { state: row.state, supplierOrder: row.supplier_order, productId: row.product_id, maxVnd: row.max_vnd, actualVnd: row.actual_vnd, vndPerUsd: row.vnd_per_usd, cnyPerUsd: row.cny_per_usd, actualCostCents: row.actual_cost_cents, updatedAt: row.updated_at, recentOrders: recent } : null })
}
export async function attachMuseSupplierOrder(env: Env, order: Order, data: Record<string, unknown>) {
  const supplierOrder = typeof data.supplierOrder === 'string' ? data.supplierOrder.trim() : ''
  if (data.confirmed !== true || typeof data.note !== 'string' || data.note.trim().length < 6 || data.note.length > 500 || data.orderVersion !== order.version || !Number.isSafeInteger(data.updatedAt) || !/^[A-Za-z0-9_-]{1,128}$/.test(supplierOrder)) throw new ApiError('请核对供应商单号并填写核查说明，订单变化后需刷新。', 409)
  const now = Date.now(), token = crypto.randomUUID()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET supplier_order=?,state='unknown',lease_token=?,updated_at=? WHERE order_id=? AND updated_at=? AND state IN ('creating','unknown') AND supplier_order IS NULL AND value IS NULL AND attempted_at IS NOT NULL AND lease_until<=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=muse_supplier_orders.order_id AND o.version=?)").bind(supplierOrder, token, now, order.id, Number(data.updatedAt), now, order.version),
    env.INTEREST_DB.prepare("UPDATE orders SET updated_at=?,version=version+1,last_event_id=? WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM muse_supplier_orders n WHERE n.order_id=orders.id AND n.lease_token=?)").bind(now, token, order.id, order.version, token),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,?,'muse_supplier-order-attached',status,status,?,version,? FROM orders WHERE id=? AND last_event_id=?").bind(token, 'admin:' + env.ADMIN_USERNAME, '管理员核对并绑定供应商单号：' + data.note.trim(), now, order.id, token),
  ])
  if (!await env.INTEREST_DB.prepare('SELECT id FROM order_events WHERE id=?').bind(token).first()) throw new ApiError('采购仍在处理或记录已更新，请刷新后核对。', 409)
  return museSupplierAdmin(env, order.id)
}
export async function confirmMuseSupplierNotPurchased(env: Env, order: Order, data: Record<string, unknown>) {
  if (data.confirmed !== true || typeof data.note !== 'string' || data.note.trim().length < 6 || data.note.length > 500 || data.orderVersion !== order.version || !Number.isSafeInteger(data.updatedAt)) throw new ApiError('请核对原采购单无扣款、无发货，并填写核查说明；订单变化后需刷新。', 409)
  const now = Date.now(), token = crypto.randomUUID()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare("UPDATE muse_supplier_orders SET state='rejected',lease_token=?,updated_at=? WHERE order_id=? AND updated_at=? AND state IN ('creating','unknown') AND lease_until<=? AND value IS NULL AND supplier_order IS NULL AND EXISTS(SELECT 1 FROM orders o WHERE o.id=muse_supplier_orders.order_id AND o.version=?)").bind(token, now, order.id, Number(data.updatedAt), now, order.version),
    env.INTEREST_DB.prepare("UPDATE orders SET status='failed',updated_at=?,version=version+1,last_event_id=? WHERE id=? AND version=? AND EXISTS(SELECT 1 FROM muse_supplier_orders n WHERE n.order_id=orders.id AND n.lease_token=? AND n.state='rejected')").bind(now, token, order.id, order.version, token),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,?,'muse_supplier-purchase-reconciled',?,status,?,version,? FROM orders WHERE id=? AND last_event_id=?").bind(token, 'admin:' + env.ADMIN_USERNAME, order.status, '管理员确认原采购单无扣款及无发货：' + data.note.trim(), now, order.id, token),
  ])
  if (!await env.INTEREST_DB.prepare('SELECT id FROM order_events WHERE id=?').bind(token).first()) throw new ApiError('采购仍在处理或记录已更新，请刷新后核对。', 409)
  return museSupplierAdmin(env, order.id)
}
