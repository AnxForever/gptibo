type Asset = { file: string; darkFile?: string; monochrome?: boolean }
export type LogoProductId = 'devin' | 'elevenlabs' | 'notion' | 'muse'

const marks: Record<LogoProductId, { symbol: Asset; wordmark?: Asset }> = {
  devin: {
    symbol: { file: 'devin', monochrome: true },
    wordmark: { file: 'devin-wordmark', darkFile: 'devin-wordmark-light' },
  },
  elevenlabs: {
    symbol: { file: 'elevenlabs', monochrome: true },
    wordmark: { file: 'elevenlabs-wordmark', monochrome: true },
  },
  notion: { symbol: { file: 'notion', darkFile: 'notion-dark' } },
  muse: { symbol: { file: 'muse' } },
}

export function OfficialProductLogo({ productId, wordmark = false }: { productId: LogoProductId; wordmark?: boolean }) {
  const mark = marks[productId]
  const asset = (wordmark ? mark.wordmark : undefined) ?? mark.symbol
  const src = `/brands/${asset.file}.svg`

  if (asset.monochrome) return <span className="official-product-logo official-logo-mask" data-brand={productId}
    style={{ maskImage: `url(${src})` }} aria-hidden="true" />

  return <span className="official-product-logo" data-brand={productId} aria-hidden="true">
    <img src={src} alt="" className={asset.darkFile ? 'logo-on-light' : undefined} />
    {asset.darkFile && <img src={`/brands/${asset.darkFile}.svg`} alt="" className="logo-on-dark" />}
  </span>
}
