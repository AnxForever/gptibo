import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Feedback } from '@/components/workspace-loading'
import { useResource } from '@/lib/use-resource'

type Preflight = {
  saleCents: number
  costCents: number
  marginCents: number
  minMarginCents: number
  stock: number
  balanceVnd: number
  eligible: boolean
  reason: string
}

export function MuseSupplierStatusPanel({ revision }: { revision: number }) {
  const [localRevision, setLocalRevision] = useState(0)
  const resource = useResource<Preflight>('/api/admin/muse_supplier/preflight?plan=muse-1b', revision + localRevision)
  const data = resource.data
  return <section className="admin-panel" aria-label="Muse 1B 售前检查">
    <div className="admin-panel-title"><h2>Muse 1B 售前检查</h2><Button variant="outline" onClick={() => setLocalRevision(value => value + 1)}>重新检查</Button></div>
    <p className="admin-panel-footnote">售价 ¥0.50。只有实时成本加最低毛利仍低于售价、库存与余额都足够时才允许下单。</p>
    <Feedback error={resource.error} loading={resource.loading} data={data} shape="compact" />
    {data && <div className="admin-metrics">{[
      ['售价', `¥${(data.saleCents / 100).toFixed(2)}`],
      ['实时成本', `¥${(data.costCents / 100).toFixed(2)}`],
      ['毛利', `¥${(data.marginCents / 100).toFixed(2)}`],
      ['库存', data.stock],
      ['供应商余额', `${data.balanceVnd.toLocaleString()} VND`],
      ['接单状态', data.eligible ? '可售' : '暂停'],
    ].map(([label, value]) => <div key={String(label)}><span>{label}</span><strong>{value}</strong></div>)}</div>}
    {data && !data.eligible && <p className="admin-code-help" role="alert">{data.reason}。请调整供应商或成本上限后再启用，避免亏损订单。</p>}
  </section>
}
