import { OfficialProductLogo } from '../official-product-logo'
import './elevenlabs.css'

// Three short phrases and the pauses between them form one continuous sample.
const amplitudes = [
  3, 5, 9, 6, 15, 27, 18, 35, 43, 32, 19, 25, 14, 8, 5, 3,
  5, 12, 22, 37, 27, 16, 32, 45, 37, 24, 31, 18, 10, 7, 3, 4,
  9, 16, 11, 23, 34, 42, 29, 17, 25, 33, 21, 14, 19, 11, 6, 3,
]
const trackWidth = amplitudes.length * 5
const waveform = amplitudes.map((height, i) => `M${i * 5 + 2.5} ${29 - height / 2}v${height}`).join(' ')

export function ElevenLabsArtwork() {
  return <div className="eleven-audio-clip" aria-hidden="true">
    <OfficialProductLogo productId="elevenlabs" wordmark />
    <svg className="eleven-clip-track" viewBox={`0 0 ${trackWidth} 64`} preserveAspectRatio="none" fill="none">
      <path className="eleven-clip-baseline" d={`M0 29h${trackWidth}`} />
      <g className="eleven-clip-samples" strokeWidth="2.75" strokeLinecap="round">
        <path className="eleven-clip-unplayed" d={waveform} />
        <path className="eleven-clip-played" d={waveform} />
      </g>
      <path className="eleven-clip-ruler" d="M0 58v4h240v-4 M30 60v2 M60 58v4 M90 60v2 M120 58v4 M150 60v2 M180 58v4 M210 60v2" />
      <g className="eleven-clip-playhead">
        <path d="M0 4v56" stroke="currentColor" strokeWidth="1.5" />
        <path d="M-3.5 0h7v4L0 7l-3.5-3z" fill="currentColor" />
      </g>
    </svg>
  </div>
}
