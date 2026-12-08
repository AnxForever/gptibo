import { ApiError, type Env } from '../platform.ts'
import { alipay } from './alipay.ts'
import { gatewayb, gatewaybConfigured } from './gatewayb.ts'
import type { PaymentProvider } from './types.ts'

export function alipayConfigured(env: Env) { return Boolean(env.ALIPAY_APP_ID && env.ALIPAY_SELLER_ID && env.ALIPAY_APP_PRIVATE_KEY && env.ALIPAY_PUBLIC_KEY) }
function configured(env: Env, id: string) {
  if (id === 'alipay') return alipayConfigured(env)
  if (id === 'gatewayb-alipay') return gatewaybConfigured(env, 'alipay')
  if (id === 'gatewayb-wxpay') return gatewaybConfigured(env, 'wxpay')
  return false
}
export function paymentProvider(env: Env, id: string): PaymentProvider {
  if (id === 'alipay' && alipayConfigured(env)) return alipay({ ALIPAY_APP_ID: env.ALIPAY_APP_ID!, ALIPAY_SELLER_ID: env.ALIPAY_SELLER_ID!, ALIPAY_APP_PRIVATE_KEY: env.ALIPAY_APP_PRIVATE_KEY!, ALIPAY_PUBLIC_KEY: env.ALIPAY_PUBLIC_KEY!, ALIPAY_GATEWAY: env.ALIPAY_GATEWAY })
  if (id === 'gatewayb-alipay' && gatewaybConfigured(env, 'alipay')) return gatewayb(env, 'alipay')
  if (id === 'gatewayb-wxpay' && gatewaybConfigured(env, 'wxpay')) return gatewayb(env, 'wxpay')
  throw new ApiError('该订单的支付渠道尚未配置，请联系支持。', 503)
}
export function defaultPaymentProvider(env: Env) {
  const selected = env.PAYMENT_PROVIDER ?? ''
  if (selected && configured(env, selected)) return selected
  for (const id of ['alipay', 'gatewayb-alipay', 'gatewayb-wxpay']) if (configured(env, id)) return id
  throw new ApiError('真实收款尚未配置。', 503)
}
export function paymentConfigured(env: Env) {
  try { defaultPaymentProvider(env); return true } catch { return false }
}
export function providerForMethod(env: Env, method: string) {
  if (method === 'alipay') {
    const selected = env.PAYMENT_PROVIDER ?? ''
    if (selected.endsWith('-alipay') && configured(env, selected)) return selected
    if (alipayConfigured(env)) return 'alipay'
    if (gatewaybConfigured(env, 'alipay')) return 'gatewayb-alipay'
  }
  if (method === 'wxpay' && gatewaybConfigured(env, 'wxpay')) return 'gatewayb-wxpay'
  throw new ApiError('该支付方式暂未开放。', 409)
}
export function paymentMethods(env: Env) {
  const methods: { method: string; name: string }[] = []
  try { providerForMethod(env, 'alipay'); methods.push({ method: 'alipay', name: '支付宝' }) } catch { /* Channel closed. */ }
  try { providerForMethod(env, 'wxpay'); methods.push({ method: 'wxpay', name: '微信支付' }) } catch { /* Channel closed. */ }
  return methods
}
