import { holdMs } from './slider.ts'

// Keep overrides local to the mounted panel. Other menu contributions stay visible.
export const powerStyle = `
[role="menu"]:has(.cw-power[data-surface="native"]),
body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) {
  box-sizing:border-box; width:min(256px, calc(100vw - 24px)); min-width:0; padding:0;
  border:.5px solid var(--dsw-alias-border-l3); border-radius:16px; corner-shape:round;
  background:var(--dsw-alias-bg-layer-2); box-shadow:0 5px 14px var(--dsw-alias-border-l1),0 2px 5px var(--dsw-alias-border-l1);
}
/* Only replace the two host rows represented by the card. */
[role="menu"]:has(.cw-power[data-surface="native"]) > button[role="menuitem"]:has([data-provider-id][data-model-id]),
[role="menu"]:has(.cw-power[data-surface="native"][data-efforts]) > button[role="menuitem"]:has([data-provider-id][data-model-id]) + button[role="menuitem"]:has(> span + span + svg),
body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) > .dsh-claude-effort { display:none }
.cw-power {
  --cw-blue:var(--dsw-alias-state-business-primary);
  --cw-edge:var(--dsw-alias-border-l2); --cw-ink:var(--dsw-alias-label-primary);
  --cw-muted:color-mix(in srgb,var(--cw-ink) 60%,var(--dsw-alias-bg-layer-2));
  position:relative; box-sizing:border-box; min-width:0; width:100%; flex:none;
  padding:10px 12px; display:flex; flex-direction:column; align-items:stretch; text-align:center;
  font-family:inherit; letter-spacing:normal; line-height:1; font-size:12px; color:var(--cw-ink);
  user-select:none; -webkit-user-select:none; -webkit-tap-highlight-color:transparent;
}
@supports (color: oklch(from currentColor l c h)) {
  .cw-power { --cw-blue:oklch(from var(--dsw-alias-state-business-primary) clamp(.628, l, .635) .196 253) }
}
.cw-power[data-surface="inline"] { min-width:min(225px, calc(100vw - 64px)); padding:9px 8px }
.cw-power button { appearance:none; box-sizing:border-box; font:inherit; margin:0; padding:0; border:0;
  background:transparent; color:var(--cw-muted); cursor:pointer; display:flex; align-items:center; justify-content:center;
  flex:none; border-radius:50%; corner-shape:round; transition:background .14s,color .14s; }
.cw-power svg { display:block; flex:none; pointer-events:none; }
.cw-power .cw-title { font-size:14px; line-height:19px; font-weight:550; margin:0 28px;
  color:color-mix(in srgb,var(--cw-blue) 62%,var(--cw-ink)); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.cw-power .cw-title > span, .cw-power .cw-hint { display:block; animation:cw-level .16s ease-out; overflow:hidden; text-overflow:ellipsis }
@keyframes cw-level { from { opacity:.5; transform:translateY(2px) } }
.cw-power .cw-model { max-width:calc(100% - 38px); align-self:center; line-height:18px; min-height:18px; border-radius:5px;
  font-size:12px; display:flex; align-items:center; gap:2px; color:var(--cw-muted); padding:0 4px; }
.cw-power .cw-model span { text-overflow:ellipsis; white-space:nowrap; overflow:hidden }
.cw-power .cw-model svg { opacity:.78 }
.cw-power .cw-reset, .cw-power .cw-lock { position:absolute; top:6px; right:6px; width:28px; height:28px; color:var(--dsw-alias-label-tertiary) }
.cw-power .cw-lock { display:grid; place-items:center }
.cw-power .cw-row { display:flex; gap:8px; align-items:center; margin-top:11px; height:28px; min-width:0 }
.cw-power .cw-infinity { height:var(--cw-orb); width:var(--cw-orb); border:1px solid var(--cw-edge); color:var(--cw-muted) }
.cw-power button:hover:not(:disabled) { color:var(--cw-ink); background:var(--dsw-alias-interactive-bg-hover) }
.cw-power button:focus-visible, .cw-power .cw-rail:has(:focus-visible) { outline:2px solid var(--cw-blue); outline-offset:2px }
.cw-power .cw-rail { min-width:0; flex:1 1 auto; height:24px; border-radius:99px; corner-shape:round;
  --cw-pos:var(--cw-drag,var(--cw-stop)); --cw-snap:.22s cubic-bezier(.19,.94,.34,1.1);
  position:relative; background:var(--cw-edge); box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l1) }
.cw-power:not([data-infinite]) .cw-rail[data-paused] { opacity:.43 }
.cw-power .cw-fill { position:absolute; inset:0; background:var(--cw-blue); border-radius:inherit; corner-shape:round;
  clip-path:inset(0 calc(100% - var(--cw-pos)) 0 0); transition:clip-path var(--cw-snap) }
.cw-power .cw-point, .cw-power .cw-knob { position:absolute; top:50%; transform:translate(-50%,-50%);
  width:4px; height:4px; border-radius:50%; corner-shape:round; background:var(--cw-ink); opacity:.28; pointer-events:none }
.cw-power .cw-point[data-lit] { background:var(--dsw-alias-label-on-color); opacity:.42 }
.cw-power .cw-knob { left:var(--cw-pos); width:var(--cw-orb); height:var(--cw-orb); opacity:1; box-sizing:border-box; z-index:1;
  background:var(--dsw-alias-label-on-color); border:.5px solid var(--cw-edge);
  box-shadow:0 1px 2px var(--dsw-alias-border-l1),0 2px 5px var(--dsw-alias-border-l1) }
.cw-power:not([data-infinite]) .cw-rail:active:not([data-paused]) .cw-knob { transform:translate(-50%,-50%) scale(1.13) }
.cw-power .cw-rail input[type="range"] { appearance:none; position:absolute; opacity:0; cursor:pointer; box-sizing:border-box;
  width:100%; height:36px; inset:-6px 0 auto; border:0; padding:0; margin:0; touch-action:pan-y pinch-zoom; -webkit-touch-callout:none }
.cw-power .cw-rail input[type="range"]:disabled { cursor:default }
.cw-power input[type="range"]::-webkit-slider-thumb { appearance:none; width:26px; height:28px }
.cw-power input[type="range"]::-moz-range-thumb { width:26px; height:28px; border:0 }
.cw-power .cw-error { margin-top:6px; color:var(--dsw-alias-state-error-primary); line-height:16px; overflow-wrap:anywhere }
.cw-power {
  --cw-orb:28px; --cw-dock:calc(8px + var(--cw-orb) / 2);
  --cw-violet:var(--dsw-alias-state-business-primary); --cw-night:var(--dsw-alias-label-deep-diving);
  --cw-glow:var(--dsw-alias-state-business-primary); --cw-snow:var(--dsw-alias-label-on-color);
}
@supports (color: oklch(from currentColor l c h)) {
  .cw-power {
    --cw-violet:oklch(from var(--dsw-alias-state-business-primary) .438 .145 300);
    --cw-night:oklch(from var(--dsw-alias-state-business-primary) .255 .114 293);
    --cw-glow:oklch(from var(--dsw-alias-state-business-primary) .595 .153 300);
    --cw-plasma:oklch(from var(--dsw-alias-state-business-primary) .61 .23 291);
    --cw-spark:oklch(from var(--dsw-alias-state-business-primary) .747 .178 301);
  }
}
.cw-power:is([data-infinite],[data-pull=hold]) .cw-title { color:color-mix(in srgb,var(--cw-violet) 82%,var(--cw-ink)) }
[data-ds-dark-theme] .cw-power:is([data-infinite],[data-pull=hold]) .cw-title { color:color-mix(in srgb,var(--cw-glow),var(--cw-ink) 40%) }
.cw-power .cw-title { transition:color .24s }
.cw-power .cw-infinity { position:relative; z-index:2; touch-action:pan-y pinch-zoom; -webkit-touch-callout:none;
  background:var(--dsw-alias-bg-layer-2); transition:color .22s,box-shadow .22s,transform .2s,translate .18s }
.cw-power .cw-infinity svg { position:relative }
.cw-power[data-pull] .cw-infinity, .cw-power[data-pull] .cw-infinity:hover:not(:disabled) {
  color:var(--cw-muted); background:var(--cw-snow); border-color:transparent; box-shadow:1px 1px 4px var(--cw-edge) }
.cw-power[data-pull] .cw-infinity::before { content:""; position:absolute; inset:3px 50% 3px -12px;
  background:var(--cw-snow); border-radius:40%; pointer-events:none }
.cw-power[data-pull=hold] .cw-infinity { color:var(--cw-edge) }
.cw-power .cw-charge { stroke:var(--cw-violet); stroke-dasharray:1; animation:cw-charge ${holdMs}ms linear }
@keyframes cw-charge { from { stroke-dashoffset:1 } to { stroke-dashoffset:0 } }
.cw-power[data-infinite] .cw-infinity, .cw-power[data-infinite] .cw-infinity:hover:not(:disabled) {
  color:var(--cw-violet); background:var(--cw-snow); border-color:var(--cw-edge);
  box-shadow:0 1px 3px var(--dsw-alias-border-l2),0 2px 6px var(--dsw-alias-border-l1) }
@media (hover:hover) and (pointer:fine) {
  .cw-power:not([data-pull]) .cw-row:not([data-dragging]) .cw-infinity:hover:not(:disabled) { transform:scale(1.045) }
  .cw-power:not([data-pull]) .cw-row:not([data-dragging]) .cw-infinity:hover:not(:disabled)::after {
    content:attr(aria-label); position:absolute; bottom:calc(100% + 6px); right:-7px; white-space:nowrap; pointer-events:none;
    color:var(--dsw-alias-label-primary-foreground); background:var(--cw-ink); border-radius:99px; padding:8px 12px;
    box-shadow:0 3px 12px var(--cw-edge); animation:cw-level .16s .4s backwards }
}
.cw-power .cw-infinity:active:not(:disabled) { transform:scale(.93) }
.cw-power .cw-infinity[aria-checked=true] svg { animation:cw-orbit .48s cubic-bezier(.22,.8,.22,1) }
.cw-power .cw-infinity[aria-checked=true]:disabled { opacity:1 }
.cw-power .cw-reset svg { transition:transform .26s }
.cw-power .cw-reset:hover:not(:disabled) svg { transform:rotate(-38deg) }
.cw-power .cw-sky {
  position:absolute; overflow:hidden; pointer-events:none; inset:0 calc(-1 * var(--cw-dock)) 0 0; border-radius:99px 0 0 99px;
  background:linear-gradient(95deg,color-mix(in srgb,var(--cw-violet) 65%,var(--cw-night)),var(--cw-night) 92%);
  isolation:isolate; opacity:0; clip-path:inset(0 var(--cw-dock) 0 0 round 99px);
  transition:clip-path .36s cubic-bezier(.2,.76,.2,1),opacity .24s;
}
.cw-power:is([data-pull],[data-infinite]) .cw-sky { opacity:1; clip-path:inset(0 var(--cw-pull,0px) 0 0 round 99px 0 0 99px) }
.cw-power[data-pull] .cw-sky { background:linear-gradient(100deg,color-mix(in srgb,var(--cw-blue) 66%,var(--cw-night)),
  var(--cw-plasma,var(--cw-violet)) 60%,var(--cw-blue)); animation:cw-join .22s ease-out }
@keyframes cw-join { from { opacity:.2 } }
.cw-power[data-infinite] .cw-infinity { translate:calc(-1 * var(--cw-pull,0px)) 0 }
.cw-power:is([data-infinite],[data-pull]) .cw-sky::before, .cw-power:is([data-infinite],[data-pull]) .cw-sky::after {
  content:""; position:absolute; inset:-150% -50%; will-change:transform;
  background:radial-gradient(ellipse 23% 90% at 50% 45%,var(--cw-glow),transparent 100%);
  animation:cw-aurora 6.4s ease-in-out infinite alternate;
}
.cw-power[data-pull] .cw-sky::before { background:radial-gradient(ellipse 31% 90% at 48% 50%,var(--cw-spark,var(--cw-glow)),transparent);
  animation-duration:1.7s; animation-delay:-.82s }
.cw-power[data-infinite] .cw-sky::after {
  inset:-100% -55%; background:radial-gradient(ellipse 24% 72% at 50% 60%,color-mix(in srgb,var(--cw-snow) 18%,var(--cw-glow)),transparent);
  animation-duration:4.7s; animation-direction:alternate-reverse; animation-delay:-1.7s; opacity:.42;
}
.cw-power .cw-star { position:absolute; z-index:1; width:var(--size); height:var(--size); border-radius:50%;
  background:var(--cw-snow); box-shadow:0 0 3px color-mix(in srgb,var(--cw-snow) 22%,transparent); opacity:.52;
  animation:cw-drift var(--speed) linear var(--offset) infinite; }
.cw-power .cw-knob { transition:left var(--cw-snap),opacity .16s,transform .16s ease }
.cw-power[data-infinite] .cw-knob { opacity:0; transform:translate(-50%,-50%) scale(.55) }
.cw-power .cw-row[data-dragging] :is(.cw-knob,.cw-fill,.cw-sky,.cw-infinity) { transition:none }
.cw-power[data-pull] .cw-row .cw-knob { box-shadow:0 1px 4px var(--cw-edge); border-color:transparent }
.cw-power .cw-row[data-dragging] :is(input,.cw-infinity) { cursor:grabbing }
.cw-power[data-infinite] .cw-infinity:not(:disabled) { cursor:grab }
@keyframes cw-drift {
  0% { opacity:0; transform:translate3d(0,0,0) scale(.4) }
  16% { opacity:.48 } 38% { opacity:.22 }
  54% { opacity:.8; transform:translate3d(calc(var(--dx) * .52),var(--dy),0) scale(1) }
  72% { opacity:.37 } 86% { opacity:.56 }
  100% { opacity:0; transform:translate3d(var(--dx),0,0) scale(.6) }
}
@keyframes cw-aurora { from { transform:translate3d(-14%,0,0) rotate(-7deg) } to { transform:translate3d(14%,0,0) rotate(8deg) } }
@keyframes cw-orbit { from { transform:rotate(-90deg) scale(.75) } to { transform:rotate(0) scale(1) } }
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky *,
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky::before,
.dsh-claude-popover-card:not([data-open="true"]) .cw-sky::after { animation-play-state:paused }
@media (prefers-reduced-motion:reduce) {
  .cw-power *, .cw-power .cw-sky::before, .cw-power .cw-sky::after { animation:none !important; transition:none !important }
}
@media (pointer:coarse), (max-width:540px) {
  [role="menu"]:has(.cw-power[data-surface="native"]),
  body .dsh-claude-effort-popover:has(> .cw-power[data-surface="effort"]) { width:min(300px, calc(100vw - 24px)) }
  .cw-power { --cw-orb:32px; padding:10px 16px 8px }
  .cw-power[data-surface=inline] { min-width:0; padding-inline:12px }
  .cw-power .cw-title { font-size:15px; line-height:21px; margin-inline:34px }
  .cw-power .cw-row { height:44px; margin-top:4px }
  .cw-power .cw-rail { height:26px }
  .cw-power .cw-rail input[type="range"] { height:44px; top:-9px }
  .cw-power .cw-infinity::after { content:""; position:absolute; inset:-7px; border-radius:50% }
  .cw-power .cw-reset, .cw-power .cw-lock { top:0; right:2px; width:44px; height:44px }
  .cw-power .cw-model { min-height:26px; max-width:calc(100% - 68px); font-size:13px; position:relative }
  .cw-power button.cw-model::before { content:""; position:absolute; inset:-17px 0 -1px }
}
`
