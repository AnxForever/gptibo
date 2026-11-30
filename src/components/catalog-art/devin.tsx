import { OfficialProductLogo } from '../official-product-logo'
import './devin.css'

export function DevinArtwork() {
  return <div className="devin-signature" aria-hidden="true">
    <svg className="devin-branch" viewBox="0 0 256 100" fill="none" strokeWidth="1.6" strokeLinecap="round" focusable="false">
      <path className="devin-branch-base" d="M18 50H96" />
      <path className="devin-branch-ink" pathLength="1" d="M30 50C42 50 39 30 52 30H68C82 30 79 50 96 50" />
      <circle className="devin-start-point" cx="18" cy="50" r="3" />
      <circle className="devin-commit-point" cx="60" cy="30" r="3" />
      <circle className="devin-merge-point" cx="96" cy="50" r="3.5" />
    </svg>
    <div className="devin-lockup"><OfficialProductLogo productId="devin" wordmark /></div>
  </div>
}
