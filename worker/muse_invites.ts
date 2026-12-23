import type { Env } from './platform.ts'
import { ApiError, json } from './platform.ts'

type InviteRow = {
  id: number
  code: string
  state: 'available' | 'assigned' | 'redeemed' | 'rewarded' | 'rejected'
  order_id: string | null
  invitee_email: string | null
  reward_tokens: number
  note: string
  created_at: number
  updated_at: number
}

const states = new Set(['available', 'assigned', 'redeemed', 'rewarded', 'rejected'])

function present(row: InviteRow) {
  return {
    id: row.id,
    code: row.code,
    state: row.state,
    orderId: row.order_id,
    inviteeEmail: row.invitee_email,
    rewardTokens: row.reward_tokens,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function cleanNote(value: unknown) {
  const note = typeof value === 'string' ? value.trim() : ''
  if (note.length > 500) throw new ApiError('备注不能超过 500 字。')
  return note
}

export async function museInviteRoutes(request: Request, env: Env, url: URL): Promise<Response> {
  const method = request.method
  if (method === 'GET' && url.pathname === '/api/admin/muse-invites') {
    const { results } = await env.INTEREST_DB.prepare('SELECT id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at FROM muse_invite_codes ORDER BY updated_at DESC,id DESC LIMIT 500').all<InviteRow>()
    const rows = (results || []).map(present)
    const summary = { total: rows.length, available: 0, assigned: 0, redeemed: 0, rewarded: 0, rejected: 0, rewardTokens: 0 }
    for (const row of rows) {
      summary[row.state]++
      summary.rewardTokens += row.rewardTokens
    }
    return json({ rows, summary })
  }
  if (method === 'POST' && url.pathname === '/api/admin/muse-invites') {
    const data = await request.json() as { code?: unknown; note?: unknown }
    const code = typeof data.code === 'string' ? data.code.trim() : ''
    if (!code || code.length > 128) throw new ApiError('邀请码不能为空且不能超过 128 字。')
    const now = Math.floor(Date.now() / 1000)
    const result = await env.INTEREST_DB.prepare('INSERT INTO muse_invite_codes(code,state,note,created_at,updated_at) VALUES(?,?,?,?,?) RETURNING id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at').bind(code, 'available', cleanNote(data.note), now, now).first<InviteRow>()
    if (!result) throw new ApiError('邀请码保存失败。')
    return json({ ok: true, item: present(result) })
  }
  if (method === 'POST' && url.pathname.startsWith('/api/admin/muse-invites/')) {
    const id = Number(url.pathname.split('/').pop())
    if (!Number.isSafeInteger(id) || id <= 0) throw new ApiError('邀请记录编号无效。')
    const data = await request.json() as { state?: unknown; orderId?: unknown; inviteeEmail?: unknown; rewardTokens?: unknown; note?: unknown }
    if (typeof data.state !== 'string' || !states.has(data.state)) throw new ApiError('邀请记录状态无效。')
    const rewardTokens = Number(data.rewardTokens || 0)
    if (!Number.isSafeInteger(rewardTokens) || rewardTokens < 0) throw new ApiError('奖励数量无效。')
    const orderId = typeof data.orderId === 'string' && data.orderId.trim() ? data.orderId.trim() : null
    const inviteeEmail = typeof data.inviteeEmail === 'string' && data.inviteeEmail.trim() ? data.inviteeEmail.trim() : null
    const result = await env.INTEREST_DB.prepare('UPDATE muse_invite_codes SET state=?,order_id=?,invitee_email=?,reward_tokens=?,note=?,updated_at=? WHERE id=? RETURNING id,code,state,order_id,invitee_email,reward_tokens,note,created_at,updated_at').bind(data.state, orderId, inviteeEmail, rewardTokens, cleanNote(data.note), Math.floor(Date.now() / 1000), id).first<InviteRow>()
    if (!result) throw new ApiError('邀请记录不存在。')
    return json({ ok: true, item: present(result) })
  }
  throw new ApiError('接口不存在。')
}
