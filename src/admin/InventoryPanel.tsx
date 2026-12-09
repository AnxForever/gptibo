import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Feedback } from '@/components/workspace-loading'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { emailProduct } from '../../shared/email-products'

type InventoryItem = { id: string; plan: string; state: 'available' | 'reserved' | 'allocated' | 'delivered' | 'quarantined'; order_id: string | null; created_at: number; updated_at: number; version: number }
type Inventory = { plans: { plan: string; available: number; reserved: number; allocated: number; delivered: number; quarantined: number }[]; items: InventoryItem[] }
const stateLabels: Record<InventoryItem['state'], string> = { available: '可发货', reserved: '已锁定', allocated: '交付处理中', delivered: '已交付', quarantined: '已隔离' }
const time = (value: number) => new Date(value).toLocaleString('zh-CN', { hour12: false })

export function InventoryPanel() {
  const [revision, setRevision] = useState(0)
  const { data, error, loading } = useResource<Inventory>('/api/admin/inventory', revision)
  const [plan, setPlan] = useState('adobe-creative-cloud-1m')
  const [value, setValue] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const lock = useRef(false)
  const refresh = () => setRevision(v => v + 1)
  const selected = data?.plans.find(row => row.plan === plan)

  async function importItem() {
    if (lock.current) return
    lock.current = true; setBusy(true); setFailure(''); setMessage('')
    try {
      const result = await api<{ imported: number }>('/api/admin/inventory', { plan, values: [value], note })
      setMessage(result.imported ? '成品号已加密入库。确认无误后，请在下方套餐中开启销售。' : '该成品号已存在，未重复入库。')
      setValue(''); setNote(''); refresh()
    } catch (e) { setFailure(errorMessage(e)) } finally { lock.current = false; setBusy(false) }
  }
  async function act(item: InventoryItem, action: 'quarantine' | 'release') {
    if (lock.current) return
    lock.current = true; setBusy(true); setFailure(''); setMessage('')
    try {
      await api(`/api/admin/inventory/${item.id}`, { action, version: item.version, note })
      setMessage(action === 'quarantine' ? '该成品号已隔离，不会再自动交付。' : '锁定已释放，成品号重新可售。')
      refresh()
    } catch (e) { setFailure(errorMessage(e)) } finally { lock.current = false; setBusy(false) }
  }

  return <section className="admin-panel" aria-label="成品号库存">
    <div className="admin-panel-title"><h2>成品号库存</h2><span>加密保存 · 付款后自动交付</span></div>
    <div className="admin-inventory-body">
      <Feedback error={failure || error} loading={loading} data={data} shape="compact" />
      {message && <p className="admin-success" role="status">{message}</p>}
      {data && <>
        <p className="admin-subtle">这里只显示库存状态，不显示账号密码。已交付或已隔离的账号不会重新进入库存；请勿在修改说明中填写账号资料。</p>
        <div className="admin-inventory-counts">{data.plans.map(row => <button key={row.plan} type="button" aria-pressed={row.plan === plan} className={row.plan === plan ? 'is-selected' : ''} onClick={() => setPlan(row.plan)}><strong>{emailProduct(row.plan)?.name ?? row.plan}</strong><span>可发货 {row.available} · 锁定 {row.reserved} · 处理中 {row.allocated} · 已交付 {row.delivered} · 隔离 {row.quarantined}</span></button>)}</div>
        <form className="admin-edit-form admin-inventory-form" onSubmit={e => { e.preventDefault(); void importItem() }}>
          <label htmlFor="inventory-plan">商品</label>
          <select id="inventory-plan" value={plan} onChange={e => setPlan(e.target.value)} disabled={busy}>{data.plans.map(row => <option key={row.plan} value={row.plan}>{emailProduct(row.plan)?.name ?? row.plan}</option>)}</select>
          <label htmlFor="inventory-value">完整成品号（可多行）</label>
          <textarea id="inventory-value" value={value} onChange={e => setValue(e.target.value)} rows={6} maxLength={8192} disabled={busy} autoComplete="off" spellCheck={false} placeholder="按供应商交付原文粘贴一个完整成品号，可包含邮箱、密码、验证码或说明。" required />
          <label htmlFor="inventory-note">修改说明</label>
          <Input id="inventory-note" value={note} onChange={e => setNote(e.target.value)} maxLength={500} disabled={busy} placeholder="例如：补入 1 个 Adobe 成品号" required />
          <div className="email-delivery-actions"><Button type="submit" disabled={busy || !value.trim() || !note.trim()}>{busy ? '处理中…' : '加密入库'}</Button>{selected && <span>当前可发货 {selected.available} 个</span>}</div>
        </form>
        <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>库存编号</th><th>状态</th><th>关联订单</th><th>最近更新</th><th>操作</th></tr></thead><tbody>{data.items.filter(item => item.plan === plan).map(item => <tr key={item.id}><td><code>{item.id}</code><small>{emailProduct(item.plan)?.name ?? item.plan}</small></td><td><span className={`admin-pill ${item.state === 'available' ? 'available' : ''}`}>{stateLabels[item.state]}</span></td><td>{item.order_id ?? '—'}</td><td>{time(item.updated_at)}</td><td>{item.state === 'available' && <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(item, 'quarantine')}>隔离</Button>}{item.state === 'reserved' && <Button variant="outline" size="sm" disabled={busy} onClick={() => void act(item, 'release')}>释放锁定</Button>}</td></tr>)}</tbody></table></div>
        {!data.items.some(item => item.plan === plan) && <div className="admin-empty"><h3>还没有库存</h3><p>在上方粘贴成品号并加密入库。</p></div>}
      </>}
    </div>
    <p className="admin-panel-footnote">新成品号入库后不会自动开启销售。请在“在售套餐”中启用商品；可发货数量由真实库存自动维护，不需要手动填写。</p>
  </section>
}
