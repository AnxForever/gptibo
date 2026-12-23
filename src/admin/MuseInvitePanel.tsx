import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Feedback } from '@/components/workspace-loading'
import { api, errorMessage } from '@/lib/api'
import { useResource } from '@/lib/use-resource'
import { MUSE_INVITE_STATES, type MuseInvite, type MuseInviteState, type MuseInviteSummary } from '../../shared/muse-invites'

const labels: Record<MuseInviteState, string> = {
  available: '可用', assigned: '已分配', redeemed: '已兑换', rewarded: '奖励已到账', rejected: '已作废',
}

type Draft = { state: MuseInviteState; orderId: string; inviteeEmail: string; rewardTokens: string; note: string }
const draftOf = (row: MuseInvite): Draft => ({ state: row.state, orderId: row.orderId ?? '', inviteeEmail: row.inviteeEmail ?? '', rewardTokens: String(row.rewardTokens || 0), note: row.note })

export function MuseInvitePanel({ revision }: { revision: number }) {
  const [localRevision, setLocalRevision] = useState(0)
  const resource = useResource<{ rows: MuseInvite[]; summary: MuseInviteSummary }>('/api/admin/muse-invites', revision + localRevision)
  const [code, setCode] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const lock = useRef(false)

  async function add() {
    if (lock.current || !code.trim()) return
    lock.current = true; setBusy(true); setError('')
    try {
      await api('/api/admin/muse-invites', { method: 'POST', body: JSON.stringify({ code, note }) })
      setCode(''); setNote(''); setLocalRevision(v => v + 1)
    } catch (e) { setError(errorMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }

  async function save(row: MuseInvite) {
    const draft = drafts[row.id] || draftOf(row)
    if (lock.current) return
    lock.current = true; setBusy(true); setError('')
    try {
      const endpoint = '/api/admin/muse-invites/' + row.id
      await api(endpoint, { method: 'POST', body: JSON.stringify({ ...draft, rewardTokens: Number(draft.rewardTokens || 0) }) })
      setLocalRevision(v => v + 1)
    } catch (e) { setError(errorMessage(e)) }
    finally { lock.current = false; setBusy(false) }
  }

  function exportCsv() {
    const rows = resource.data?.rows || []
    const csv = ['邀请码,状态,订单,受邀邮箱,奖励Token,备注,更新时间', ...rows.map(row => [row.code, labels[row.state], row.orderId || '', row.inviteeEmail || '', row.rewardTokens, row.note, new Date(row.updatedAt * 1000).toISOString()].map(value => `"${String(value).replace(/"/g, '""')}"`).join(','))].join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a'); a.href = url; a.download = 'muse-invites.csv'; a.click(); URL.revokeObjectURL(url)
  }

  const summary = resource.data?.summary
  return <section className="admin-panel" aria-label="Muse 邀请奖励登记">
    <div className="admin-panel-title"><h2>Muse 邀请码与奖励登记</h2><Button variant="outline" onClick={exportCsv}>导出 CSV</Button></div>
    <p className="admin-panel-footnote">仅登记合法邀请码与真实到账奖励。不提供批量注册、自动养号或验卡绕过。</p>
    <Feedback error={error || resource.error} loading={resource.loading} data={resource.data} shape="compact" />
    {summary && <div className="admin-metrics">{[
      ['全部', summary.total], ['可用', summary.available], ['已兑换', summary.redeemed], ['奖励已到账', summary.rewarded], ['奖励 Token', summary.rewardTokens.toLocaleString()],
    ].map(([label, value]) => <div key={String(label)}><span>{label}</span><strong>{value}</strong></div>)}</div>}
    <div className="admin-filters">
      <Input aria-label="Muse 邀请码" value={code} onChange={e => setCode(e.target.value)} maxLength={128} placeholder="输入合法 Muse 邀请码" />
      <Input aria-label="邀请码备注" value={note} onChange={e => setNote(e.target.value)} maxLength={500} placeholder="备注（可选）" />
      <Button onClick={() => void add()} disabled={busy || !code.trim()}>添加邀请码</Button>
    </div>
    <div className="admin-table-scroll"><table className="admin-table"><thead><tr><th>邀请码</th><th>状态</th><th>订单</th><th>受邀邮箱</th><th>奖励 Token</th><th>备注</th><th>操作</th></tr></thead><tbody>
      {(resource.data?.rows || []).map(row => {
        const draft = drafts[row.id] || draftOf(row)
        const update = (patch: Partial<Draft>) => setDrafts(prev => ({ ...prev, [row.id]: { ...draft, ...patch } }))
        return <tr key={row.id}>
          <td className="admin-order-id">{row.code}</td>
          <td><select aria-label={`${row.code} 状态`} value={draft.state} onChange={e => update({ state: e.target.value as MuseInviteState })}>{MUSE_INVITE_STATES.map(state => <option key={state} value={state}>{labels[state]}</option>)}</select></td>
          <td><Input aria-label={`${row.code} 订单`} value={draft.orderId} onChange={e => update({ orderId: e.target.value })} maxLength={128} /></td>
          <td><Input aria-label={`${row.code} 受邀邮箱`} value={draft.inviteeEmail} onChange={e => update({ inviteeEmail: e.target.value })} maxLength={254} /></td>
          <td><Input aria-label={`${row.code} 奖励 Token`} value={draft.rewardTokens} onChange={e => update({ rewardTokens: e.target.value.replace(/\D/g, '') })} inputMode="numeric" /></td>
          <td><Input aria-label={`${row.code} 备注`} value={draft.note} onChange={e => update({ note: e.target.value })} maxLength={500} /></td>
          <td><Button variant="outline" disabled={busy} onClick={() => void save(row)}>保存</Button></td>
        </tr>
      })}
    </tbody></table></div>
    {resource.data && !resource.data.rows.length && <div className="admin-empty"><h3>暂无邀请码</h3><p>添加合法邀请码后，可在这里登记兑换与奖励到账情况。</p></div>}
  </section>
}
