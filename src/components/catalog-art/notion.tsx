import { OfficialProductLogo } from '../official-product-logo'
import './notion.css'

export function NotionArtwork() {
  return <div className="notion-document" aria-hidden="true">
    <div className="notion-document-page">
      <div className="notion-document-heading"><OfficialProductLogo productId="notion" /><span /></div>
      <div className="notion-document-tasks">
        {[0, 1, 2].map(row => <div className="notion-document-task" key={row}>
          <span className="notion-document-box">
            <svg viewBox="0 0 12 12" fill="none"><path d="m2 6 2.6 2.6L10 3" pathLength="1" /></svg>
          </span>
          <span className="notion-document-line" />
        </div>)}
      </div>
    </div>
  </div>
}
