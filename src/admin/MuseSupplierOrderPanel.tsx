import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Feedback } from '@/components/workspace-loading'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import type { ServerOrder } from '@/lib/use-store'

type Purchase = { state: string; supplierOrder: string | null; productId: string | null; maxVnd: number; actualVnd: number | null; vndPerUsd: number; cnyPerUsd: number; actualCostCents: number | null; updatedAt: number; recentOrders?: { orderId: string; productName?: string; quantity: number; totalVnd: number; status: string }[] }
export function MuseSupplierOrderPanel({ order, onSaved }: { order: ServerOrder; onSaved: () => void }) {
  const endpoint = `/api/admin/orders/${order.id}/muse_supplier`
  const resource = useResource<{ purchase: Purchase | null }>(endpoint, order.version)
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), lock = useRef(false)
  const [confirmed, setConfirmed] = useState(false), [note, setNote] = useState(''), [supplierOrder, setSupplierOrder] = useState('')
  async function sync(action?: 'attach-order' | 'confirm-not-purchased') {
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try {
      await api(endpoint, action ? { action, confirmed, note, supplierOrder, orderVersion: order.version, updatedAt: resource.data?.purchase?.updatedAt } : { action: 'sync' })
      onSaved()
    } catch (e) { setError(errorMessage(e)); onSaved() }
    finally { lock.current = false; setBusy(false) }
  }
  const purchase = resource.data?.purchase
  const saleCents = Math.round(order.price * 100)
  const marginCents = purchase?.actualCostCents != null ? saleCents - purchase.actualCostCents : null
  const labels: Record<string, string> = { prepared: '等待付款确认或补充库存、余额', creating: '采购处理中', unknown: '原采购结果待核对', pending: '供应商正在准备交付', purchased: '采购已核验，账号资料已交付', rejected: '采购未完成，请处理原订单售后' }
  const vnd = purchase?.actualVnd != null ? purchase.actualVnd.toLocaleString('vi-VN') : null
  return <section className="email-delivery-panel" aria-label="Muse 自动采购记录">
    <h3>Muse 自动采购记录</h3>
    <Feedback error={error || resource.error} loading={resource.loading} data={resource.data} shape="compact" />
    {purchase && <p>{labels[purchase.state]}<br />供应商单号：{purchase.supplierOrder ?? '尚未确认'}<br />成本：{vnd !== null ? `${vnd} VND / ¥${(purchase.actualCostCents! / 100).toFixed(2)}` : '待核验'} · 毛利：{marginCents !== null ? `¥${(marginCents / 100).toFixed(2)}` : '待核验'} · 汇率 {purchase.vndPerUsd} VND/USDT · {purchase.cnyPerUsd} CNY/USD</p>}
    {marginCents !== null && marginCents < 10 && <p role="alert" className="admin-code-help">该订单毛利低于 ¥0.10，请核对售价与供应商成本，后续订单可能已被自动暂停。</p>}
    <Button variant="outline" disabled={busy} onClick={() => void sync()}>{busy ? '正在核对…' : '核对采购与发货进度'}</Button>
    {purchase && !purchase.supplierOrder && ['creating', 'unknown'].includes(purchase.state) && <>
      <details>
        <summary>已核实原采购没有扣款及发货</summary>
        <p>请先在供应商后台核对原订单。登记后停止自动采购，允许售后退款。</p>
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} /> 已核实无扣款、无发货</label>
        <Input aria-label="采购核查说明" value={note} onChange={e => setNote(e.target.value)} maxLength={500} disabled={busy} />
        <Button variant="outline" disabled={busy || !confirmed || note.trim().length < 6} onClick={() => void sync('confirm-not-purchased')}>登记采购未发生</Button>
      </details>
      <details>
        <summary>已在供应商后台找到原订单</summary>
        <p>系统不会自动匹配或重建立单。请核对商品、数量和金额后，绑定供应商单号再查询交付内容。</p>
        {!!purchase.recentOrders?.length && <ul>{purchase.recentOrders.map(row => <li key={row.orderId}>{row.orderId} · {row.productName ?? 'Muse'} · {row.quantity} 件 · {row.totalVnd.toLocaleString('vi-VN')} VND · {row.status}</li>)}</ul>}
        <Input aria-label="供应商单号" value={supplierOrder} onChange={e => setSupplierOrder(e.target.value)} maxLength={128} disabled={busy} placeholder="输入已核实的供应商单号" />
        <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} disabled={busy} /> 已核对供应商单号属于本订单</label>
        <Input aria-label="供应商单号核查说明" value={note} onChange={e => setNote(e.target.value)} maxLength={500} disabled={busy} />
        <Button variant="outline" disabled={busy || !confirmed || note.trim().length < 6 || !supplierOrder.trim()} onClick={() => void sync('attach-order')}>绑定供应商单号并核对</Button>
      </details>
    </>}
  </section>
}
