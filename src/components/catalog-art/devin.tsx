import { OfficialProductLogo } from '../official-product-logo'
import './devin.css'

export function DevinArtwork() {
  return <div className="devin-diff" aria-hidden="true">
    <div className="devin-diff-header">
      <OfficialProductLogo productId="devin" wordmark />
      <svg className="devin-diff-check" viewBox="0 0 20 16" fill="none">
        <path d="m2 8 5 5L18 2" pathLength="1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
    <div className="devin-diff-lines">
      <div className="devin-diff-removed"><span>−</span><code>return a</code></div>
      <div className="devin-diff-added"><span>+</span><code>return a + b</code></div>
    </div>
  </div>
}
