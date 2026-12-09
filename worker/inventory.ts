import { EMAIL_PRODUCTS, isInventoryPlan } from '../shared/email-products.ts'
import { ApiError, body, json, type Env, type Statement } from './platform.ts'
import { getOrder, type Order } from './order-state.ts'
import { deliveryEligibilitySql, emailCheckoutEnabled, sendSavedDelivery } from './email-delivery.ts'
import { membershipDeliveryMessage } from './email.ts'

export type InventoryState = 'available' | 'reserved' | 'allocated' | 'delivered' | 'quarantined'
type InventoryItem = { id: string; plan: string; state: InventoryState; order_id: string | null; created_at: number; updated_at: number; version: number }
type SecretItem = InventoryItem & { credential_ciphertext: Uint8Array; credential_fingerprint: string }
type Counts = { plan: string; available: number; reserved: number; allocated: number; delivered: number; quarantined: number }
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const inventoryPlanIds = () => Object.keys(EMAIL_PRODUCTS).filter(isInventoryPlan)
const releasableOrder = "o.status='cancelled' AND o.refunded_cents=0 AND (NOT EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id) OR EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.state='closed'))"
const terminalOrder = "o.status='cancelled' OR o.refunded_cents>0 OR EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.state='closed')"
const eligibleOrder = (order: Order) => order.mode === 'live' && !order.is_test && order.payment_status === 'paid' && !order.refund_hold && !order.refunded_cents && !order.redemption_blocked && ['session', 'processing'].includes(order.status)

function authBytes(env: Env) {
  const secret = env.AUTH_SECRET
  if (!secret || !/^[a-fA-F0-9]{64}$/.test(secret)) throw new ApiError('本地库存加密配置尚未就绪。', 503)
  return Uint8Array.from(secret.match(/../g)!, pair => Number.parseInt(pair, 16))
}
export function inventoryConfigured(env: Env) {
  try { authBytes(env); return true } catch { return false }
}
export function inventoryPaymentEnabled(env: Env) {
  return emailCheckoutEnabled(env) && inventoryConfigured(env)
}
export async function inventoryCheckoutEnabled(env: Env) {
  if (!emailCheckoutEnabled(env) || !inventoryConfigured(env)) return false
  const plans = inventoryPlanIds()
  if (!plans.length) return false
  const row = await env.INTEREST_DB.prepare(`SELECT 1 FROM inventory_items WHERE state='available' AND plan IN (${plans.map(() => '?').join(',')}) LIMIT 1`).bind(...plans).first()
  return Boolean(row)
}

/** Normalize only line endings. Spaces and tabs can be part of a credential. */
export function normalizeInventoryPayload(input: unknown) {
  if (typeof input !== 'string') throw new ApiError('请填写有效的账号资料。')
  const value = input.replace(/\r\n?/g, '\n')
  if (!value.trim() || encoder.encode(value).byteLength > 8192) throw new ApiError('账号资料不能为空且不能超过 8192 字节。')
  // oxlint-disable-next-line no-control-regex -- Credential validation intentionally rejects control bytes.
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value)) throw new ApiError('账号资料包含不支持的控制字符。')
  return value
}
async function fingerprintKey(env: Env) {
  return crypto.subtle.importKey('raw', authBytes(env), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}
async function encryptionKey(env: Env) {
  const material = await crypto.subtle.importKey('raw', authBytes(env), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('gptibo/local-inventory/v1'), info: encoder.encode('credential/aes-gcm') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}
const aad = (id: string, plan: string) => encoder.encode(`gptibo/local-inventory/v1:${id}:${plan}`)
async function fingerprint(env: Env, value: string) {
  const digest = await crypto.subtle.sign('HMAC', await fingerprintKey(env), encoder.encode('gptibo/local-inventory/v1:fingerprint:' + value))
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
}
async function encrypt(env: Env, id: string, plan: string, value: string) {
  const nonce = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: aad(id, plan), tagLength: 128 }, await encryptionKey(env), encoder.encode(value)))
  const packed = new Uint8Array(1 + nonce.length + ciphertext.length)
  packed[0] = 1
  packed.set(nonce, 1)
  packed.set(ciphertext, 1 + nonce.length)
  return packed
}
async function decrypt(env: Env, item: SecretItem) {
  const packed = item.credential_ciphertext
  if (!(packed instanceof Uint8Array) || packed.byteLength < 30 || packed[0] !== 1) throw new ApiError('账号资料无法安全读取，请恢复原加密配置后重试。', 503)
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: packed.slice(1, 13), additionalData: aad(item.id, item.plan), tagLength: 128 }, await encryptionKey(env), packed.slice(13))
    const value = normalizeInventoryPayload(decoder.decode(plain))
    if (await fingerprint(env, value) !== item.credential_fingerprint) throw new Error('Fingerprint mismatch')
    return value
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('账号资料无法安全读取，请恢复原加密配置后重试。', 503)
  }
}

/** Guard the order INSERT itself so a stock race cannot create an unfillable order. */
export const inventoryOrderGuard = " AND EXISTS(SELECT 1 FROM inventory_items i WHERE i.plan=c.id AND i.state='available' AND i.order_id IS NULL) AND c.stock>0"
export function reserveInventoryStatement(env: Env, orderId: string, now: number): Statement {
  return env.INTEREST_DB.prepare("UPDATE inventory_items SET state='reserved',order_id=?,updated_at=?,version=version+1 WHERE id=(SELECT id FROM inventory_items WHERE plan=(SELECT plan FROM orders WHERE id=?) AND state='available' AND order_id IS NULL ORDER BY created_at,id LIMIT 1) AND EXISTS(SELECT 1 FROM orders WHERE id=? AND mode='live' AND is_test=0 AND payment_status='unpaid' AND redemption_blocked=0 AND refund_hold=0 AND refunded_cents=0) RETURNING id").bind(orderId, now, orderId, orderId)
}
export function decrementInventoryStockStatement(env: Env, orderId: string, now: number): Statement {
  return env.INTEREST_DB.prepare("UPDATE catalog_plans SET stock=stock-1,version=version+1,updated_at=? WHERE id=(SELECT plan FROM orders WHERE id=?) AND stock>0 AND EXISTS(SELECT 1 FROM inventory_items WHERE order_id=? AND state='reserved')").bind(now, orderId, orderId)
}
function stockFromAvailableStatement(env: Env, plan: string, now: number): Statement {
  return env.INTEREST_DB.prepare("UPDATE catalog_plans SET stock=(SELECT COUNT(*) FROM inventory_items WHERE plan=? AND state='available'),version=version+1,updated_at=? WHERE id=?").bind(plan, now, plan)
}

export async function fulfillInventory(env: Env, id: string) {
  let item = await env.INTEREST_DB.prepare('SELECT id,plan,state,order_id,created_at,updated_at,version,credential_ciphertext,credential_fingerprint FROM inventory_items WHERE order_id=?').bind(id).first<SecretItem>()
  if (!item || item.state === 'delivered' || item.state === 'quarantined') return
  const order = await getOrder(env, id)
  if (!eligibleOrder(order)) return
  if (item.state === 'allocated') {
    await sendSavedDelivery(env, order)
    await markInventoryDelivered(env, id)
    return
  }
  if (item.state !== 'reserved') return
  // Decrypt before the atomic claim. Concurrent callers may read the same
  // ciphertext, but only one versioned claim can create/send the frozen draft.
  const value = await decrypt(env, item)
  const instructions = await env.INTEREST_DB.prepare('SELECT delivery_instructions FROM catalog_plans WHERE id=?').bind(item.plan).first<{ delivery_instructions: string }>()
  if (!instructions?.delivery_instructions || !env.RESEND_FROM) throw new ApiError('发货邮件配置尚未就绪。', 503)
  const message = JSON.stringify({ from: env.RESEND_FROM, to: [order.customer_email], ...membershipDeliveryMessage('cdk', order.id, value, instructions.delivery_instructions, item.plan) })
  const event = crypto.randomUUID(), now = Date.now()
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare(`UPDATE inventory_items SET state='allocated',updated_at=?,version=version+1 WHERE id=? AND order_id=? AND state='reserved' AND version=? AND EXISTS(SELECT 1 FROM orders WHERE id=? AND ${deliveryEligibilitySql})`).bind(now, item.id, id, item.version, id),
    env.INTEREST_DB.prepare(`INSERT INTO email_deliveries(order_id,kind,value,instructions,mail_body,request_key,created_at,updated_at) SELECT id,'cdk',?,?,?,?,?,? FROM orders WHERE id=? AND ${deliveryEligibilitySql} AND EXISTS(SELECT 1 FROM inventory_items i WHERE i.order_id=orders.id AND i.state='allocated' AND i.version=?) ON CONFLICT(order_id) DO NOTHING`).bind(value, instructions.delivery_instructions, message, crypto.randomUUID(), now, now, id, item.version + 1),
    env.INTEREST_DB.prepare(`UPDATE orders SET status='processing',started_at=COALESCE(started_at,?),updated_at=?,version=version+1,last_event_id=? WHERE id=? AND ${deliveryEligibilitySql} AND EXISTS(SELECT 1 FROM inventory_items i WHERE i.order_id=orders.id AND i.state='allocated') AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=orders.id) AND NOT EXISTS(SELECT 1 FROM order_events e WHERE e.order_id=orders.id AND e.action='inventory-allocated')`).bind(now, now, event, id),
    env.INTEREST_DB.prepare("INSERT INTO order_events(id,order_id,actor,action,from_status,to_status,note,order_version,created_at) SELECT ?,id,'system','inventory-allocated',status,status,'本地库存已锁定，账号资料已冻结为邮件草稿',version,? FROM orders WHERE id=? AND last_event_id=?").bind(event, now, id, event),
  ])
  if (!await env.INTEREST_DB.prepare('SELECT id FROM order_events WHERE id=?').bind(event).first()) return
  await sendSavedDelivery(env, await getOrder(env, id))
  await markInventoryDelivered(env, id)
}
async function markInventoryDelivered(env: Env, id: string) {
  await env.INTEREST_DB.prepare("UPDATE inventory_items SET state='delivered',updated_at=?,version=version+1 WHERE order_id=? AND state='allocated' AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=inventory_items.order_id AND d.status='sent') AND EXISTS(SELECT 1 FROM orders o WHERE o.id=inventory_items.order_id AND o.status='success')").bind(Date.now(), id).run()
}

function requiredNote(data: Record<string, unknown>) {
  // oxlint-disable-next-line no-control-regex -- Audit notes must remain single-line metadata.
  if (typeof data.note !== 'string' || !data.note.trim() || data.note.trim().length > 500 || /[\u0000-\u001F\u007F]/.test(data.note)) throw new ApiError('请填写 1–500 字的处理说明。')
  return data.note.trim()
}
async function importInventory(request: Request, env: Env) {
  const data = await body(request, 900_000)
  if (typeof data.plan !== 'string' || !isInventoryPlan(data.plan)) throw new ApiError('该套餐不支持本地库存导入。')
  if (!Array.isArray(data.values) || data.values.length < 1 || data.values.length > 50) throw new ApiError('每次请导入 1–50 条账号资料。')
  const note = requiredNote(data)
  const plan = await env.INTEREST_DB.prepare('SELECT id FROM catalog_plans WHERE id=?').bind(data.plan).first<{ id: string }>()
  if (!plan) throw new ApiError('套餐不存在。', 404)
  const statements: Statement[] = [], fingerprints = new Set<string>(), now = Date.now()
  for (const raw of data.values) {
    const value = normalizeInventoryPayload(raw)
    const digest = await fingerprint(env, value)
    if (fingerprints.has(digest)) continue
    fingerprints.add(digest)
    const id = crypto.randomUUID()
    statements.push(env.INTEREST_DB.prepare('INSERT INTO inventory_items(id,plan,credential_ciphertext,credential_fingerprint,state,created_at,updated_at) VALUES (?,?,?,?,\'available\',?,?) ON CONFLICT(credential_fingerprint) DO NOTHING').bind(id, plan.id, await encrypt(env, id, plan.id, value), digest, now, now))
  }
  if (!statements.length) return json({ imported: 0 })
  const audit = crypto.randomUUID()
  statements.push(stockFromAvailableStatement(env, plan.id, now))
  statements.push(env.INTEREST_DB.prepare('INSERT INTO admin_audit(id,action,target_id,note,created_at) VALUES (?,?,?,?,?)').bind(audit, 'inventory-import', plan.id, `${env.ADMIN_USERNAME}: requested=${data.values.length}; ${note}`, now))
  const results = await env.INTEREST_DB.batch(statements)
  const imported = results.slice(0, -2).reduce<number>((sum, result) => {
    const row = result as { changes?: number; meta?: { changes?: number } }
    return sum + Number(row.meta?.changes ?? row.changes ?? 0)
  }, 0)
  return json({ imported })
}
async function changeInventory(request: Request, env: Env, id: string) {
  if (request.method !== 'POST') throw new ApiError('请求方式不支持。', 405)
  const data = await body(request), note = requiredNote(data)
  if (data.action !== 'quarantine' && data.action !== 'release') throw new ApiError('库存操作无效。')
  if (!Number.isSafeInteger(data.version)) throw new ApiError('库存版本无效。')
  const item = await env.INTEREST_DB.prepare('SELECT id,plan,state,order_id,version FROM inventory_items WHERE id=?').bind(id).first<InventoryItem>()
  if (!item) throw new ApiError('库存条目不存在。', 404)
  if (item.version !== data.version) throw new ApiError('库存已更新，请刷新后重试。', 409)
  const allowed = data.action === 'release' ? item.state === 'reserved' && Boolean(item.order_id) : item.state === 'available'
  if (!allowed) throw new ApiError('当前库存状态不支持此操作。', 409)
  if (item.state === 'reserved') {
    const order = await env.INTEREST_DB.prepare('SELECT o.status,o.refunded_cents,EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id) has_payment,EXISTS(SELECT 1 FROM payments p WHERE p.order_id=o.id AND p.state=\'closed\') closed FROM orders o WHERE o.id=?').bind(item.order_id!).first<{ status: string; refunded_cents: number; has_payment: number; closed: number }>()
    if (!order || order.status !== 'cancelled' || order.refunded_cents || (order.has_payment && !order.closed)) throw new ApiError('仅已取消或支付已关闭且未退款的订单可释放预留库存。', 409)
  }
  const now = Date.now(), event = crypto.randomUUID(), next = data.action === 'release' ? 'available' : 'quarantined'
  await env.INTEREST_DB.batch([
    env.INTEREST_DB.prepare(`UPDATE inventory_items SET state=?,order_id=NULL,updated_at=?,version=version+1 WHERE id=? AND version=? AND state=? AND ((?='quarantined' AND ?='available') OR (?='available' AND ?='reserved' AND EXISTS(SELECT 1 FROM orders o WHERE o.id=inventory_items.order_id AND (${releasableOrder}))))`).bind(next, now, id, item.version, item.state, next, item.state, next, item.state),
    stockFromAvailableStatement(env, item.plan, now),
    env.INTEREST_DB.prepare('INSERT INTO admin_audit(id,action,target_id,note,created_at) SELECT ?,?,?,?,? FROM inventory_items WHERE id=? AND state=? AND version=?').bind(event, 'inventory-' + data.action, id, `${env.ADMIN_USERNAME}: ${item.state}→${next}; ${note}`, now, id, next, item.version + 1),
  ])
  if (!await env.INTEREST_DB.prepare('SELECT id FROM admin_audit WHERE id=?').bind(event).first()) throw new ApiError('库存已更新，请刷新后重试。', 409)
  return json({ ok: true })
}

export async function inventoryAdminRoute(request: Request, env: Env, url: URL) {
  const plans = inventoryPlanIds()
  if (!plans.length) throw new ApiError('尚未配置本地库存套餐。', 404)
  if (url.pathname === '/api/admin/inventory') {
    if (request.method === 'GET') {
      const filter = url.searchParams.get('plan')
      if (filter && !plans.includes(filter)) throw new ApiError('该套餐不支持本地库存。')
      const visiblePlans = filter ? [filter] : plans
      const placeholders = visiblePlans.map(() => '?').join(',')
      const [counts, items] = await Promise.all([
        env.INTEREST_DB.prepare(`SELECT plan,SUM(state='available') available,SUM(state='reserved') reserved,SUM(state='allocated') allocated,SUM(state='delivered') delivered,SUM(state='quarantined') quarantined FROM inventory_items WHERE plan IN (${placeholders}) GROUP BY plan`).bind(...visiblePlans).all<Counts>(),
        env.INTEREST_DB.prepare(`SELECT id,plan,state,order_id,created_at,updated_at,version FROM inventory_items WHERE plan IN (${placeholders}) ORDER BY created_at DESC,id DESC LIMIT 1000`).bind(...visiblePlans).all<InventoryItem>(),
      ])
      const byPlan = new Map(counts.results.map(row => [row.plan, row]))
      return json({ plans: visiblePlans.map(plan => ({ plan, available: 0, reserved: 0, allocated: 0, delivered: 0, quarantined: 0, ...byPlan.get(plan) })), items: items.results })
    }
    if (request.method === 'POST') return importInventory(request, env)
    throw new ApiError('请求方式不支持。', 405)
  }
  const match = url.pathname.match(/^\/api\/admin\/inventory\/([a-zA-Z0-9-]+)$/)
  if (match) return changeInventory(request, env, match[1])
  throw new ApiError('未找到库存接口。', 404)
}

/** Runs without any supplier configuration and never guesses an unpaid order. */
export async function reconcileInventory(env: Env) {
  const now = Date.now()
  const due = (await env.INTEREST_DB.prepare(`SELECT i.order_id FROM inventory_items i JOIN orders o ON o.id=i.order_id WHERE i.order_id IS NOT NULL AND i.state IN ('reserved','allocated') AND o.procurement_kind='inventory' AND ((o.mode='live' AND o.is_test=0 AND o.payment_status='paid' AND o.refund_hold=0 AND o.refunded_cents=0 AND o.redemption_blocked=0 AND o.status IN ('session','processing')) OR (i.state='allocated' AND EXISTS(SELECT 1 FROM email_deliveries d WHERE d.order_id=o.id AND d.status='sent'))) ORDER BY i.updated_at LIMIT 10`).all<{ order_id: string }>()).results
  for (const row of due) { try { await fulfillInventory(env, row.order_id) } catch { /* Keep ciphertext/draft for the next pass; never log payloads. */ } }
  const terminal = (await env.INTEREST_DB.prepare(`SELECT i.id,i.plan,i.state,i.order_id,CASE WHEN i.state='reserved' AND ${releasableOrder} THEN 1 ELSE 0 END releasable FROM inventory_items i JOIN orders o ON o.id=i.order_id WHERE (i.state='reserved' AND (${terminalOrder})) OR (i.state='allocated' AND (${terminalOrder})) ORDER BY i.updated_at LIMIT 100`).all<InventoryItem & { releasable: number }>()).results
  for (const item of terminal) {
    const release = item.state === 'reserved' && item.releasable === 1
    const guard = release ? releasableOrder : terminalOrder
    await env.INTEREST_DB.prepare(`UPDATE inventory_items SET state=?,order_id=NULL,updated_at=?,version=version+1 WHERE id=? AND state=? AND EXISTS(SELECT 1 FROM orders o WHERE o.id=inventory_items.order_id AND (${guard}))`).bind(release ? 'available' : 'quarantined', now, item.id, item.state).run()
    await stockFromAvailableStatement(env, item.plan, now).run()
  }
}
