export type MuseInviteState = 'available' | 'assigned' | 'redeemed' | 'rewarded' | 'rejected'

export type MuseInvite = {
  id: number
  code: string
  state: MuseInviteState
  orderId: string | null
  inviteeEmail: string | null
  rewardTokens: number
  note: string
  createdAt: number
  updatedAt: number
}

export type MuseInviteSummary = {
  total: number
  available: number
  assigned: number
  redeemed: number
  rewarded: number
  rejected: number
  rewardTokens: number
}

export const MUSE_INVITE_STATES: MuseInviteState[] = ['available', 'assigned', 'redeemed', 'rewarded', 'rejected']

export function summarizeMuseInvites(rows: Pick<MuseInvite, 'state' | 'rewardTokens'>[]): MuseInviteSummary {
  const summary: MuseInviteSummary = { total: rows.length, available: 0, assigned: 0, redeemed: 0, rewarded: 0, rejected: 0, rewardTokens: 0 }
  for (const row of rows) {
    summary[row.state]++
    summary.rewardTokens += row.rewardTokens
  }
  return summary
}
