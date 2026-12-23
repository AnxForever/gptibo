import type { RefObject } from 'react'
import { ArrowRight, Info } from 'lucide-react'
import { Button } from './ui/button'
import { DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'
import { ORDER_PLANS, type PlanId } from '@/lib/demo-orders'
import { productForPlan } from '@/lib/products'
import { isMuseBoostPlan } from '../../shared/muse-boost'
import '@/styles/purchase-notice.css'

function fulfillmentNotice(plan: PlanId) {
  if (isMuseBoostPlan(plan)) return {
    emphasis: 'Muse Token 代充：付款后使用你填写的本人 6 位邀请码自动补充 Token。',
    steps: ['请填写本人 Muse 账户设置中的 6 位邀请码，仅包含字母和数字。', '付款确认后自动提交代充任务，可在原订单查看处理状态。', '任务完成后请登录 Muse 核对 Token 余额；实际到账以 Muse 页面为准。'],
  }
  if (plan === 'muse-invite-assist') return {
    emphasis: 'Muse 新用户邀请协助：人工交付合法邀请码与兑换说明，不承诺固定 token 到账。',
    steps: ['付款确认后，邀请码与兑换说明将发送至下单邮箱，也可在订单页查看。', '请自行注册 Muse 新账号，并在注册后 48 小时内按说明兑换。', '实际 token 与兑换结果以 Muse 页面为准；不要购买、共享或批量注册账号。'],
  }
  if (plan === 'muse-1b') return {
    emphasis: 'Muse AI 1B Tokens，售价 ¥0.50，本套餐不支持售后质保。',
    steps: ['付款确认后自动发货，在订单页或下单邮箱查看账号资料。', '请使用干净美国 IP 登录；上游可能要求人工验证或绑定支付方式。', '首次生成视频请使用简单英文提示词，例如 A running dog in a park。', '不要转发账号资料，也不要用同一设备批量登录多个账号。'],
  }
  if (plan === 'muse-31b') return {
    emphasis: 'Muse AI 账号自动发货，本套餐不支持售后质保。',
    steps: ['付款确认后自动发货，在订单页或下单邮箱查看账号资料。', '请完整保存资料，使用干净 IP 尽快登录并自行核对结果。', '购买后不要修改账号资料或绑定 Facebook，不要转发账号资料。'],
  }
  if (plan === 'muse-2b') return {
    emphasis: 'Muse AI 账号自动发货，提供 2 小时登录质保。',
    steps: ['付款确认后自动发货，在订单页或下单邮箱查看账号资料。', '请完整保存资料，使用干净 IP 尽快登录；首次登录即结束质保。', '购买后不要修改账号资料或绑定 Facebook，不要转发账号资料。'],
  }
  switch (productForPlan(plan).id) {
    case 'chatgpt': return {
      emphasis: '成品号自动发货，付款确认后在订单页和下单邮箱查看账号资料。',
      steps: ['付款确认后自动发货，在订单页或下单邮箱查看 ChatGPT 账号邮箱与密码。', '首次登录后请立即修改密码，勿将账号资料转发给他人。', '商品提供 1 个月质保，质保期内无法登录可通过原订单申请售后。'],
    }
    case 'gemini': return {
      emphasis: '现成账号自动发货，付款确认后在订单页和下单邮箱查看账号资料。',
      steps: ['付款确认后自动发货，在订单页或下单邮箱查看账号邮箱与密码。', '首次登录后请立即修改密码，勿将账号资料转发给他人。', '登录后请核对 Gemini Plus 会员状态，有疑问可通过原订单联系支持。'],
    }
    case 'duolingo': return {
      emphasis: '需自行兑换 CDK，付款后会员不会自动到账。',
      steps: ['发货后，在订单或邮箱中复制兑换 CDK。', '按领取说明进入兑换页面，核对多邻国账号后兑换。', '兑换完成后，登录对应账号确认会员状态。'],
    }
    case 'gmail': return {
      emphasis: '账号资料邮件交付，请确保邮箱能正常收件。',
      steps: ['付款后查收账号资料与说明，同时检查垃圾邮件。', '购买当天完成首次登录，留意登录要求与质保范围。'],
    }
    case 'elevenlabs': return {
      emphasis: '现成稳定账号自动发货，付款后 30 分钟内必须登录并修改密码。',
      steps: ['付款确认后自动发货，在订单页或邮箱查收四段资料：邮箱、邮箱密码、Creator 密码、邮箱查看链接。', '账号为现成稳定账号，含 131K 积分/月；收到后 30 分钟内登录并修改密码，超时或逾期提交的售后不再受理。'],
    }
    case 'muse': return {
      emphasis: '历史 Muse 高级账号订单，资料自动交付。',
      steps: ['请在订单页或下单邮箱查看账号资料。', '历史订单按购买时页面说明处理，请勿转发账号资料。'],
    }
    case 'notion': return {
      emphasis: '付款确认后自动发货，请在订单页或下单邮箱查收开通资料。',
      steps: ['付款确认后自动发货，开通资料与说明会在订单页显示并发送至下单邮箱。', '请按邮件正文指引完成使用，勿将资料转发给他人。'],
    }
    case 'adobe': return {
      emphasis: '成品号自动发货，付款确认后在订单页和下单邮箱查看完整账号资料。',
      steps: ['付款确认后自动发货，在订单页或下单邮箱查看完整账号资料与领取说明。', '请完整复制交付原文，登录后及时修改可自行修改的密码，勿将账号转发给他人。', '登录后请核对 Creative Cloud 全家桶会员状态；购买前请确认所需应用、地区与账号使用限制。'],
    }
    case 'devin': return {
      emphasis: '仅 1 份，付款后由工作人员人工发送专属开通链接。',
      steps: ['付款确认后，专属开通链接与说明会发送到下单邮箱，也可在订单页查看。', '用你的 Devin 账号打开链接并按页面提示开通，开通后核对 Devin Max 订阅状态。', '链接仅限本订单使用，请勿转发给他人。'],
    }
    case 'x-premium': return {
      emphasis: '付款前请核对 X 用户名与订阅周期。',
      steps: ['填写并验证用户名，无需提供密码或 Cookie。', '付款后在订单查看进度，完成后前往 X 确认会员。'],
    }
    case 'codex-sms': return {
      emphasis: '单次接码服务，请先确认适用范围。',
      steps: ['付款后在订单获取手机号，再按指引查询验证码。', '接收结果在原订单查看，无需提交 ChatGPT Session。'],
    }
    default: return {
      emphasis: ORDER_PLANS.find(item => item.id === plan)?.renewalOnly ? '仅支持已有订阅续费，请确认账号符合要求。' : '付款后需连接账号并提交充值。',
      steps: ['核对套餐和金额，付款后按指引连接 ChatGPT 账号。', '在原订单查看结果；等待或超时时请勿重复下单。'],
    }
  }
}

// Render inside PurchaseFlow's existing popup so continuing never swaps focus traps.
export function PurchaseNotice({ plan, purchaseNote, supportsWarranty = true, titleRef, onCancel, onContinue }: { plan: PlanId; purchaseNote?: string; supportsWarranty?: boolean; titleRef: RefObject<HTMLHeadingElement | null>; onCancel: () => void; onContinue: () => void }) {
  const product = productForPlan(plan)
  const notice = fulfillmentNotice(plan)
  return <>
      <DialogHeader>
        <DialogTitle ref={titleRef} tabIndex={-1}>下单须知</DialogTitle>
        <DialogDescription>{product.name} · {ORDER_PLANS.find(item => item.id === plan)?.name}</DialogDescription>
      </DialogHeader>
      <div className="purchase-notice-body">
        <div className="purchase-notice-emphasis"><Info size={16} aria-hidden="true" /><strong>{notice.emphasis}</strong></div>
        <ol className="purchase-notice-steps">{notice.steps.map(step => <li key={step}>{step}</li>)}</ol>
        {!supportsWarranty && <section className="purchase-notice-product" role="note"><h3>不支持售后质保</h3><p>该商品不支持售后质保，购买后无法提交售后申请。请确认接受此说明后再继续下单；如有疑问，请先联系商店客服。</p></section>}
        {purchaseNote?.trim() && <section className="purchase-notice-product"><h3>购买提醒</h3><p>{purchaseNote}</p></section>}
        <p className="purchase-notice-help">领取有疑问？请先联系支持，确认后再购买。</p>
      </div>
      <footer className="purchase-notice-footer">
        <div className="purchase-notice-actions"><Button variant="outline" onClick={onCancel}>暂不购买</Button><Button onClick={onContinue}>继续下单 <ArrowRight size={16} /></Button></div>
      </footer>
  </>
}
