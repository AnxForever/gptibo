import { ApiError, type Env, type Statement } from '../platform.ts'
import { getOrder } from '../order-state.ts'
import { emailCheckoutEnabled, sendSavedDelivery, validateValue } from '../email-delivery.ts'
import { emailProduct } from '../../shared/email-products.ts'
import { membershipDeliveryMessage } from '../email.ts'
import { CanbosoBalance, CanbosoInventory, CanbosoRejected, USD_MICROS_PER_CENT, configuration, credentialHash, deliveryValue, isCanbosoPlan, mappings, order as supplierOrder, products, purchase, purchaseReceipt, rate, usdMicros, validateProduct, type SupplierOrder } from './client.ts'

type Purchase = { order_id: string; product_id: string; credential_hash: string; request_key: string; request_body: string; max_usd_cents: number; cny_per_usd: number; instructions: string; supplier_account: string; state: string; supplier_order: string | null; actual_usd_cents: number | null; actual_usd_micros: number | null; actual_cost_cents: number | null; delivery: string | null; value: string | null; attempted_at: number | null; lease_token: string | null; lease_until: number; next_check_at: number; updated_at: number }
type Snapshot = { productId: string; fingerprint: string; ceiling: number; fx: number; instructions: string }
const retryDelay = 10_000, ambiguousRetryDelay = 30_000
const find = (env: Env, id: string) => env.INTEREST_DB.prepare('SELECT * FROM canboso_orders WHERE order_id=?').bind(id).first<Purchase>()
const eligibility = "mode='live' AND is_test=0 AND payment_status='paid' AND refund_hold=0 AND refunded_cents=0 AND redemption_blocked=0 AND status IN ('session','processing')"
export function canbosoCheckoutEnabled(env: Env) {
  try { configuration(env); return env.CANBOSO_CHECKOUT_ENABLED === 'true' && rate(env) > 0 && emailCheckoutEnabled(env) } catch { return false }
}
export async function canbosoSnapshot(env: Env, plan: string, sale: number, supply: number | undefined, instructions: string): Promise<Snapshot> {
  if (!isCanbosoPlan(plan) || !canbosoCheckoutEnabled(env)) throw new ApiError('该商品自动发货暂未开放。', 409)
  const mapping = mappings[plan], fx = rate(env), ceiling = mapping.maxUsdCents, cost = Math.ceil(ceiling * fx)
  if (cost >= sale || (supply !== undefined && (cost >= supply || supply > sale))) throw new ApiError('采购成本与售价不匹配。', 409)
  validateProduct(await products(env), mapping.productId, ceiling)
  return { productId: mapping.productId, fingerprint: await credentialHash(env), ceiling, fx, instructions }
}
export function canbosoSnapshotStatement(env: Env, id: string, snapshot: Snapshot): Statement {
  return env.INTEREST_DB.prepare('INSERT INTO canboso_orders(order_id,product_id,credential_hash,request_key,request_body,max_usd_cents,cny_per_usd,instructions,supplier_account,updated_at) SELECT id,?,?,?,?,?,?,?,?,? FROM orders WHERE id=? ON CONFLICT DO NOTHING')
    .bind(snapshot.productId, snapshot.fingerprint, purchaseReceipt(id), JSON.stringify({ product_id: snapshot.productId, quantity: 1 }), snapshot.ceiling, snapshot.fx, snapshot.instructions, mappings['chatgpt-plus-1m'].account, Date.now(), id)
}
async function prepareDelivery(env: Env, row: Purchase, lease: string) {
  if (!row.value || !env.RESEND_FROM) return
  const order = await getOrder(env, row.order_id), product = emailProduct(order.plan)!
  const message = JSON.stringify({ from: env.RESEND_FROM, to: [order.customer_email], ...membershipDeliveryMessage(product.kind, order.id, row.value, row.instructions, order.plan) })
  const event = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare(`INSERT INTO email_deliveries(order_id,kind,value,instructions,mail_body,request_key,created_at,updated_at) SELECT id,?,?,?,?,?,?,? FROM orders WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM canboso_orders n WHERE n.order_id=orders.id AND n.state='purchased' AND n.lease_token=?) ON CONFLICT DO NOTHING`).bind(product.kind, row.value, row.instructions, message, crypto.randomUUID(), now, now, order.id, lease),
    env.INTEREST_DB.prepare(`UPDATE orders SET status='processing',updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=orders.id) AND NOT EXISTS(SELECT 1 FROM order_events e WHERE e.order_id=orders.id AND e.action='canboso-delivered')`).bind(now, event, order.id),
    env.INTEREST_DB.prepare("UPDATE catalog_plans SET stock=stock-1 WHERE id=(SELECT plan FROM orders WHERE id=?) AND stock>0 AND EXISTS(SELECT 1 FROM orders WHERE id=? AND last_event_id=?)").bind(order.id, order.id, event),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','canboso-delivered','processing',status,'采购已核验，领取资料已交付订单页，准备邮件发货',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, now, order.id, event),
  ])
  await sendSavedDelivery(env, await getOrder(env, order.id))
}
async function deferPurchase(env: Env, row: Purchase, lease: string, delay: number) {
  await env.INTEREST_DB.prepare("UPDATE canboso_orders SET state='pending',next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(Date.now() + delay, Date.now(), row.order_id, lease).run()
}
async function rejectPurchase(env: Env, row: Purchase, lease: string) {
  const event = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare("UPDATE canboso_orders SET state='rejected',updated_at=? WHERE order_id=? AND lease_token=?").bind(now, row.order_id, lease),
    env.INTEREST_DB.prepare(`UPDATE orders SET status='failed',updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM canboso_orders n WHERE n.order_id=orders.id AND n.lease_token=? AND n.state='rejected')`).bind(now, event, row.order_id, lease),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','canboso-purchase-failed','processing',status,'供应商确认采购失败或已退款，请通过原订单处理客户售后',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, now, row.order_id, event),
  ])
}
async function settle(env: Env, row: Purchase, lease: string, result: SupplierOrder) {
  if (result.orderCode && row.supplier_order && result.orderCode !== row.supplier_order) throw new ApiError('原采购订单信息待核对。', 409)
  if (result.productId && result.productId !== row.product_id) throw new ApiError('原采购商品信息待核对。', 409)
  if (result.quantity !== undefined && result.quantity !== 0 && result.quantity !== 1) throw new ApiError('原采购数量待核对。', 409)
  if (result.status === 'cancelled' || result.status === 'refunded' || result.status === 'failed') { await rejectPurchase(env, row, lease); return }
  if (result.status !== 'completed') { await deferPurchase(env, row, lease, retryDelay); return }
  const accounts = result.delivery?.accounts ?? []
  if (accounts.length === 0) { await deferPurchase(env, row, lease, retryDelay); return }
  if (accounts.length !== 1) throw new ApiError('采购交付数量待核对。', 409)
  const charged = usdMicros(result.payment?.amount)
  if (result.payment?.currency !== 'USD' || charged <= 0 || charged > row.max_usd_cents * USD_MICROS_PER_CENT) throw new ApiError('采购金额或币种待核对。', 409)
  const value = validateValue('cdk', deliveryValue(accounts[0]))
  await env.INTEREST_DB.prepare("UPDATE canboso_orders SET state='purchased',actual_usd_micros=?,actual_usd_cents=?,actual_cost_cents=?,delivery=?,value=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(charged, Math.round(charged / USD_MICROS_PER_CENT), Math.round(charged * row.cny_per_usd / USD_MICROS_PER_CENT), JSON.stringify(accounts), value, Date.now(), row.order_id, lease).run()
  await prepareDelivery(env, (await find(env, row.order_id))!, lease)
}
export async function fulfillCanboso(env: Env, id: string) {
  let row = await find(env, id)
  if (!row || row.state === 'rejected' || row.next_check_at > Date.now()) return
  const ambiguous = row.attempted_at !== null
  if (!ambiguous && !canbosoCheckoutEnabled(env)) return
  if (row.credential_hash !== await credentialHash(env)) throw new ApiError('采购凭据已变化，请恢复原凭据核对原单。', 409)
  const lease = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.prepare(`UPDATE canboso_orders SET lease_token=?,lease_until=?,updated_at=? WHERE order_id=? AND lease_until<=? AND EXISTS(SELECT 1 FROM orders WHERE id=canboso_orders.order_id AND ${eligibility})`).bind(lease, now + 90000, now, id, now).run()
  row = (await find(env, id))!
  if (row.lease_token !== lease) return
  try {
    if (row.state === 'purchased') { await prepareDelivery(env, row, lease); return }
    if (row.attempted_at === null) {
      validateProduct(await products(env), row.product_id, row.max_usd_cents)
      const event = crypto.randomUUID(), attempted = Date.now()
      await env.INTEREST_DB.batch([
        env.INTEREST_DB.prepare("UPDATE canboso_orders SET state='creating',attempted_at=?,updated_at=? WHERE order_id=? AND lease_token=? AND attempted_at IS NULL AND lease_until>?").bind(attempted, attempted, id, lease, attempted),
        env.INTEREST_DB.prepare(`UPDATE orders SET status='processing',started_at=COALESCE(started_at,?),updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${eligibility} AND EXISTS(SELECT 1 FROM canboso_orders n WHERE n.order_id=orders.id AND n.lease_token=? AND n.attempted_at=?)`).bind(attempted, attempted, event, id, lease, attempted),
        env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','canboso-purchase-start','session',status,'付款已确认，开始自动采购',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, attempted, id, event),
      ])
      row = (await find(env, id))!
      if (row.lease_token !== lease || row.attempted_at !== attempted || row.state !== 'creating') return
    }
    if (!row.supplier_order) {
      let created: SupplierOrder
      try { created = await purchase(env, row.product_id, row.request_key) }
      catch (error) {
        if (error instanceof CanbosoBalance || error instanceof CanbosoRejected) {
          if (ambiguous) { await deferPurchase(env, row, lease, ambiguousRetryDelay); return }
          await rejectPurchase(env, row, lease); throw error
        }
        if (error instanceof CanbosoInventory) { await deferPurchase(env, row, lease, retryDelay); return }
        throw error
      }
      await env.INTEREST_DB.prepare('UPDATE canboso_orders SET supplier_order=? WHERE order_id=? AND lease_token=?').bind(created.orderCode!, id, lease).run()
      row = (await find(env, id))!
      await settle(env, row, lease, created); return
    }
    let result: SupplierOrder
    try { result = await supplierOrder(env, row.supplier_order) }
    catch (error) {
      if (error instanceof CanbosoRejected) { await deferPurchase(env, row, lease, retryDelay); return }
      throw error
    }
    if (result.status === 'completed' && (result.delivery?.accounts?.length ?? 0) === 0) {
      result = await purchase(env, row.product_id, row.request_key)
      if (result.orderCode !== row.supplier_order) throw new ApiError('原采购订单信息待核对。', 409)
    }
    await settle(env, row, lease, result)
  } catch (error) {
    await env.INTEREST_DB.prepare("UPDATE canboso_orders SET state=CASE WHEN state='creating' THEN 'unknown' ELSE state END,next_check_at=?,updated_at=? WHERE order_id=? AND lease_token=?").bind(Date.now() + 60000, Date.now(), id, lease).run()
    throw error
  } finally { await env.INTEREST_DB.prepare('UPDATE canboso_orders SET lease_until=0 WHERE order_id=? AND lease_token=?').bind(id, lease).run() }
}
export async function reconcileCanboso(env: Env) {
  const rows = (await env.INTEREST_DB.prepare(`SELECT n.order_id FROM canboso_orders n JOIN orders o ON o.id=n.order_id WHERE n.state<>'rejected' AND n.next_check_at<=? AND n.lease_until<=? AND o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 AND o.status IN ('session','processing') ORDER BY n.updated_at LIMIT 4`).bind(Date.now(), Date.now()).all<{ order_id: string }>()).results
  for (const row of rows) { try { await fulfillCanboso(env, row.order_id) } catch { /* Keep the original receipt for the next pass. */ } }
}
