import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { Env } from '../platform.ts'
import { boundedResponseText } from '../bounded-response.ts'
import { amountCents, amountText, type PaymentOrder, type PaymentProvider, type PaymentResult } from './types.ts'

export type GatewayBConfig = { pid: string; key: string; type: 'alipay' | 'wxpay'; channelId: string; base: string }
const tradePattern = /^[A-Za-z0-9_-]{1,100}$/
const encoder = new TextEncoder()

export function gatewaybConfig(env: Env, type: 'alipay' | 'wxpay'): GatewayBConfig {
  const pid = env.GATEWAYB_PID ?? '', key = env.GATEWAYB_KEY ?? '', channelId = (type === 'alipay' ? env.GATEWAYB_ALIPAY_CID : env.GATEWAYB_WXPAY_CID) ?? ''
  let url: URL
  try { url = new URL(env.GATEWAYB_API_BASE ?? '') } catch { throw new Error('Invalid gateway configuration') }
  if (env.GATEWAYB_ENABLED !== 'true' || !/^[1-9][0-9]{0,19}$/.test(pid) || key.length < 16 || key.length > 256 || key.trim() !== key || (channelId && !/^[0-9]+(,[0-9]+)*$/.test(channelId)) || url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error('Invalid gateway configuration')
  return { pid, key, type, channelId, base: url.origin + url.pathname.replace(/\/+$/, '') }
}
export function gatewaybConfigured(env: Env, type: 'alipay' | 'wxpay') {
  try { return Boolean(gatewaybConfig(env, type).channelId) } catch { return false }
}
export async function gatewaybOrderID(id: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(id))
  return Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}
function canonical(fields: Record<string, string>) {
  return Object.keys(fields).filter(key => !['sign', 'sign_type'].includes(key) && fields[key] !== '').sort().map(key => `${key}=${fields[key]}`).join('&')
}
function signature(fields: Record<string, string>, key: string) {
  return createHash('md5').update(canonical(fields) + key, 'utf8').digest('hex')
}
function sameSignature(left: string, right: string) {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

// The gateway returns a flat object of string/number/null scalars. Reject
// duplicate keys and nested values before JSON.parse can hide them.
function flatResponse(raw: string) {
  let index = 0
  const skip = () => { while (/\s/.test(raw[index] ?? '')) index++ }
  const expect = (char: string) => { skip(); if (raw[index] !== char) throw new Error('Invalid gateway response'); index++ }
  expect('{')
  const fields: Record<string, string> = {}
  skip()
  if (raw[index] === '}') { index++; skip(); if (index !== raw.length) throw new Error('Invalid gateway response'); return fields }
  while (index < raw.length) {
    skip()
    if (raw[index] !== '"') throw new Error('Invalid gateway response')
    index++; let key = ''
    while (index < raw.length && raw[index] !== '"') {
      if (raw[index] === '\\') { index++; if (index >= raw.length) throw new Error('Invalid gateway response') }
      key += raw[index++]
    }
    if (raw[index] !== '"' || Object.hasOwn(fields, key)) throw new Error('Invalid gateway response')
    index++; expect(':')
    skip(); const start = index
    if (raw[index] === '"') {
      index++
      while (index < raw.length && raw[index] !== '"') { if (raw[index] === '\\') index++; index++ }
      if (raw[index] !== '"') throw new Error('Invalid gateway response')
      index++
    } else {
      while (index < raw.length && raw[index] !== ',' && raw[index] !== '}') index++
    }
    const value = raw.slice(start, index).trim()
    if (!value || value.startsWith('[') || value.startsWith('{') || !/^(?:"(?:[^"\\]|\\.)*"|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?|null)$/.test(value)) throw new Error('Invalid gateway response')
    const parsed: unknown = JSON.parse(value)
    if (parsed !== null && typeof parsed !== 'string' && typeof parsed !== 'number') throw new Error('Invalid gateway response')
    fields[key] = parsed === null ? '' : String(parsed)
    skip()
    if (raw[index] === '}') { index++; skip(); if (index !== raw.length) throw new Error('Invalid gateway response'); return fields }
    expect(',')
  }
  throw new Error('Invalid gateway response')
}
async function call(config: GatewayBConfig, path: string, fields: Record<string, string>, get: boolean) {
  const clean = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== ''))
  let url = config.base + path, init: RequestInit
  if (get) {
    url += '?' + new URLSearchParams(clean).toString()
    init = { method: 'GET', headers: { 'User-Agent': 'anx-storefront/1.0' }, redirect: 'manual', signal: AbortSignal.timeout(8000) }
  } else {
    const form = new FormData()
    for (const [key, value] of Object.entries(clean)) form.append(key, value)
    init = { method: 'POST', headers: { 'User-Agent': 'anx-storefront/1.0' }, body: form, redirect: 'manual', signal: AbortSignal.timeout(8000) }
  }
  try {
    const response = await fetch(url, init)
    const raw = await boundedResponseText(response, 65536)
    if (!response.ok) throw new Error('Gateway unavailable')
    const result = flatResponse(raw)
    if (result.code !== '1') throw new Error('Gateway request rejected')
    return result
  } catch (error) {
    if (error instanceof Error && ['Gateway unavailable', 'Gateway request rejected'].includes(error.message)) throw new Error(error.message)
    throw new Error('Gateway result unconfirmed')
  }
}
async function result(fields: Record<string, string>, config: GatewayBConfig, id: string): Promise<PaymentResult> {
  const pendingWithoutTrade = fields.status === '0' && !fields.trade_no && !fields.trade_status
  if (!id || id.length > 128 || fields.out_trade_no !== await gatewaybOrderID(id) || fields.pid !== config.pid || fields.type !== config.type || (!pendingWithoutTrade && !tradePattern.test(fields.trade_no ?? ''))) throw new Error('Gateway payment identity mismatch')
  return { orderId: id, amountCents: amountCents(fields.money), status: fields.status === '0' ? 'pending' : 'paid', ...(fields.trade_no ? { tradeNo: fields.trade_no } : {}) }
}
export function gatewayb(env: Env, type: 'alipay' | 'wxpay'): PaymentProvider {
  const config = gatewaybConfig(env, type)
  const query = async (order: PaymentOrder) => {
    const fields = await call(config, '/api.php', { act: 'order', pid: config.pid, key: config.key, out_trade_no: await gatewaybOrderID(order.id) }, true)
    const parsed = await result(fields, config, order.id)
    if (parsed.amountCents !== order.amountCents || !['0', '1'].includes(fields.status)) throw new Error('Gateway query identity mismatch')
    return parsed
  }
  return {
    id: 'gatewayb-' + type, account: `${config.pid}:${config.base}`, refundStrategy: 'single-attempt',
    async create(order, notifyUrl) {
      if (!order.clientIp || !isIP(order.clientIp) || order.expiresAt <= Date.now()) throw new Error('Gateway requires a valid client IP')
      const fields: Record<string, string> = { pid: config.pid, cid: config.channelId, type: config.type, out_trade_no: await gatewaybOrderID(order.id), notify_url: notifyUrl, name: Array.from(order.subject).slice(0, 100).join(''), money: amountText(order.amountCents), clientip: order.clientIp, param: order.id, sign_type: 'MD5' }
      fields.sign = signature(fields, config.key)
      const created = await call(config, '/mapi.php', fields, false)
      const verified = await query(order)
      if (!tradePattern.test(created.trade_no ?? '') || (verified.tradeNo && verified.tradeNo !== created.trade_no)) throw new Error('Gateway cashier trade not verified')
      const qr = created.qrcode || created.payurl
      let url: URL
      try { url = new URL(qr) } catch { throw new Error('Invalid gateway cashier URL') }
      if (!url.hostname || url.username || url.password || (url.protocol !== 'https:' && !(type === 'wxpay' && url.protocol === 'weixin:' && url.hostname === 'wxpay'))) throw new Error('Invalid gateway cashier URL')
      return { qr: url.toString() }
    },
    query,
    async close() { return false },
    async refund(order, refund) {
      if (!order.tradeNo || refund.amountCents > order.amountCents || !/^[A-Za-z0-9_-]{1,64}$/.test(refund.id)) throw new Error('Invalid gateway refund')
      const original = await query(order)
      if (original.status !== 'paid' || original.tradeNo !== order.tradeNo) throw new Error('Gateway original payment not verified')
      await call(config, '/api.php?act=refund', { pid: config.pid, key: config.key, out_trade_no: await gatewaybOrderID(order.id), money: amountText(refund.amountCents) }, false)
      return { refunded: true, tradeNo: original.tradeNo }
    },
    async queryRefund() { throw new Error('Gateway refund requires manual reconciliation') },
    async notification(request) {
      if (request.method !== 'GET' || new URL(request.url).search.length > 16385) throw new Error('Invalid gateway notification')
      const params = new URL(request.url).searchParams
      for (const key of params.keys()) if (params.getAll(key).length !== 1) throw new Error('Duplicate gateway notification field')
      const fields: Record<string, string> = {}
      params.forEach((value, key) => { fields[key] = value })
      if (fields.sign_type !== 'MD5' || !sameSignature(signature(fields, config.key), fields.sign ?? '') || fields.trade_status !== 'TRADE_SUCCESS') throw new Error('Invalid gateway notification signature or status')
      const paid = await result(fields, config, fields.param)
      return { ...paid, status: 'paid' }
    },
    acknowledge(accepted) { return new Response(accepted ? 'success' : 'failure', { status: accepted ? 200 : 400, headers: { 'Cache-Control': 'no-store' } }) },
  }
}
