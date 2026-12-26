import { html } from '../vendor/preact-htm.js';

// The assistant's face: a small friendly robot. Colours come from the theme (see .robot in app.css),
// so it follows light and dark mode. `mood` is 'idle', 'wave' (welcome page) or 'think' (while replying).
export function Robot({ size = 64, mood = 'idle', label }) {
  return html`<svg class="robot ${mood}" width=${size} height=${size} viewBox="0 0 120 120" role=${label ? 'img' : undefined} aria-label=${label} aria-hidden=${label ? undefined : 'true'}>
    <line class="r-wire" x1="60" y1="16" x2="60" y2="30" />
    <circle class="r-bulb" cx="60" cy="12" r="6" />
    <rect class="r-ear" x="11" y="50" width="11" height="22" rx="5.5" />
    <rect class="r-ear" x="98" y="50" width="11" height="22" rx="5.5" />
    <rect class="r-head" x="20" y="28" width="80" height="64" rx="26" />
    <rect class="r-face" x="31" y="40" width="58" height="38" rx="17" />
    <g class="r-eyes"><ellipse class="r-eye" cx="48" cy="57" rx="6" ry="7" /><ellipse class="r-eye" cx="72" cy="57" rx="6" ry="7" /></g>
    <path class="r-mouth" d="M51 68 q9 7 18 0" />
    <circle class="r-cheek" cx="40" cy="69" r="3.5" /><circle class="r-cheek" cx="80" cy="69" r="3.5" />
    <rect class="r-body" x="38" y="94" width="44" height="18" rx="9" />
    <g class="r-arm"><rect class="r-ear" x="86" y="96" width="22" height="9" rx="4.5" /></g>
  </svg>`;
}
