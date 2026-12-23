import { emailBrand } from './brand.ts'
import * as React from 'react'
import { Body, Container, Head, Heading, Html, Img, Preview, Section, Text } from 'react-email'

export default function BoostDeliveryEmail() {
  return <Html lang="zh-CN"><Head /><Preview>您的 Muse Token 代充任务已完成。</Preview>
    <Body style={{ margin: 0, padding: '40px 16px', background: '#f5f5f7', color: '#202124', fontFamily: '-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",Arial,sans-serif' }}>
      <Container style={{ maxWidth: '560px' }}><Img src={emailBrand.logo} width="32" height="32" alt={emailBrand.name} style={{ marginBottom: '24px' }} />
        <Section style={{ padding: '32px 24px', background: '#fff', borderRadius: '20px', borderTop: '4px solid #6b6f7a' }}>
          <Text style={{ wordBreak: 'break-all', fontSize: '12px', color: '#72757c' }}>{emailBrand.name} · Muse Token 代充</Text>
          <Heading as="h1" style={{ fontSize: '26px' }}>您的 Muse Token 代充已完成。</Heading>
          <Text style={{ fontSize: '14px', lineHeight: '24px' }}>系统已使用您下单时填写的本人 Muse 邀请码提交代充任务。请登录对应 Muse 账户查看 Token 余额。</Text>
          <Section style={{ background: '#f4f4f6', padding: '20px', borderRadius: '12px' }}><Text style={{ fontSize: '14px', lineHeight: '24px', whiteSpace: 'pre-wrap', wordBreak: 'break-all', fontFamily: 'monospace' }}>__RECHARGE_DELIVERY_VALUE__</Text></Section>
          <Text style={{ fontSize: '14px', fontWeight: 600 }}>结果说明</Text><Text style={{ fontSize: '14px', lineHeight: '24px', whiteSpace: 'pre-line' }}>__RECHARGE_DELIVERY_INSTRUCTIONS__</Text>
          <Text style={{ fontSize: '12px', color: '#72757c', wordBreak: 'break-all' }}>订单号：__RECHARGE_DELIVERY_ORDER__</Text>
          <Text style={{ fontSize: '13px', lineHeight: '22px' }}>邀请码仅用于本人账户，不要向他人提供账号密码。如对结果有疑问，请回到 <a href={emailBrand.orders}>我的订单</a>，通过原订单联系支持。</Text>
        </Section><Text style={{ wordBreak: 'break-all', fontSize: '11px', color: '#858790' }}>{emailBrand.name} · 独立服务商，此邮件仅用于商品交付，请勿直接回复。</Text>
      </Container>
    </Body></Html>
}
