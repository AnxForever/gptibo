import './adobe.css'

export function AdobeArtwork() {
  return <div className="adobe-artboard" aria-hidden="true">
    <div className="adobe-art-glow" />
    <div className="adobe-art-window">
      <div className="adobe-art-toolbar"><span /><span /><span /><b>Creative Cloud</b></div>
      <div className="adobe-art-canvas">
        <svg viewBox="0 0 120 120" fill="none"><path d="M60 14 104 100H16L60 14Z" stroke="currentColor" strokeWidth="8" strokeLinejoin="round" /><path d="m60 48 27 52H33l27-52Z" fill="currentColor" opacity=".22" /></svg>
        <span>Create</span>
      </div>
    </div>
    <div className="adobe-art-apps"><span>Ps</span><span>Ai</span><span>Pr</span></div>
  </div>
}
