import { emailBrand } from './brand.ts'
import * as React from 'react'
import { Body, Container, Head, Heading, Html, Img, Preview, Section, Text } from 'react-email'

export default function InviteDeliveryEmail() {
  return <Html lang="zh-CN"><Head /><Preview>您的 Muse 新用户邀请码与兑换说明已准备好。</Preview>
    <Body style={{ margin: 0, padding: '40px 16px', background: '#f5f5f7', color: '#202124', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",Arial,sans-serif' }}>
      <Container style={{ maxWidth: '560px' }}><Img src={emailBrand.logo} width="32" height="32" alt={emailBrand.name} style={{ marginBottom: '24px' }} />
        <Section style={{ padding: '32px 24px', background: '#fff', borderRadius: '20px', borderTop: '4px solid #6b6f7a' }}>
          <Text style={{ wordBreak: 'break-all', fontSize: '12px', color: '#72757c' }}>{emailBrand.name} · Muse 邀请协助</Text>
          <Heading as="h1" style={{ fontSize: '26px' }}>您的 Muse 邀请码已发货。</Heading>
          <Text style={{ fontSize: '14px', lineHeight: '24px' }}>请使用<strong>您本人新注册的 Muse 账号</strong>兑换，并在注册后 48 小时内完成。实际 token 数量与兑换结果以 Muse 页面为准，本服务不承诺固定到账数量。</Text>
          <Section style={{ background: '#f4f4f6', padding: '20px', borderRadius: '12px' }}><Text style={{ fontSize: '14px', lineHeight: '24px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontFamily: 'monospace' }}>__RECHARGE_DELIVERY_VALUE__</Text></Section>
          <Text style={{ fontSize: '14px', fontWeight: 600 }}>兑换说明</Text><Text style={{ fontSize: '14px', lineHeight: '24px', whiteSpace: 'pre-line' }}>__RECHARGE_DELIVERY_INSTRUCTIONS__</Text>
          <Text style={{ fontSize: '12px', color: '#72757c', wordBreak: 'break-all' }}>订单号：__RECHARGE_DELIVERY_ORDER__</Text>
          <Text style={{ fontSize: '13px', lineHeight: '22px' }}>不要购买、共享或批量注册账号，也不要向他人提供账号密码。邀请码仅限本订单的新用户使用；如兑换失败，请回到 <a href={emailBrand.orders}>我的订单</a>，通过原订单联系支持。</Text>
        </Section><Text style={{ wordBreak: 'break-all', fontSize: '11px', color: '#858790' }}>{emailBrand.name} · 独立服务商，此邮件仅用于商品交付，请勿直接回复。</Text>
      </Container>
    </Body></Html>
}
