import type { ReactElement, SyntheticEvent } from 'react'

export type Portal = (children: ReactElement, target: Element, key?: string) => ReactElement
export function timeLabel(value: number) {
  const seconds = Math.max(0, Math.floor(value))
  const two = (x: number) => String(x).padStart(2, '0')
  const minutes = Math.floor(seconds / 60)
  return (minutes >= 60 ? `${Math.floor(minutes / 60)}:` : '') + two(minutes % 60) + ':' + two(seconds % 60)
}

export const videoStyles = `
/* Claude reserves space for tall image previews on both wrappers. Keep that
   space for mixed image rails, but let rows of file cards size to their content. */
body[data-dsh-claude-style] [data-composer-card] .cw-video-files ~ div:has(> div > [role="group"]) {
  min-height:0 !important; padding-block:10px 2px !important;
}
body[data-dsh-claude-style] [data-composer-card] .cw-video-files ~ div > div > [role="group"] { min-height:0 !important }
/* Only replace the glyph and details of a ready card. DSH owns rail order, retry, progress and remove. */
:is(div,span):has(> .cw-video) > :is(:first-child,:nth-child(2)):not(.cw-video) { display:none }
.cw-video { display:flex; gap:10px; align-items:center; padding:0; min-width:0; flex:1; background:none; border:0;
  color:inherit; cursor:pointer; font:inherit; text-align:start; border-radius:8px; overflow:hidden }
.cw-video:focus-visible, .cw-ref:focus-visible { outline:2px solid var(--dsw-alias-state-business-primary); outline-offset:2px }
.cw-cover { position:relative; display:grid; flex:none; place-items:center; width:56px; height:42px; overflow:hidden;
  background:var(--dsw-alias-interactive-bg-hover); border-radius:7px }
.cw-cover video { width:100%; height:100%; object-fit:cover; position:absolute; inset:0; pointer-events:none }
.cw-cover svg { position:relative; width:22px; height:22px; color:var(--dsw-alias-button-primary-fill); border-radius:50%;
  background:var(--dsw-alias-label-primary-foreground); opacity:.92 }
.cw-video-copy { display:grid; min-width:0; gap:3px; padding-inline-end:4px; color:var(--dsw-alias-label-primary); line-height:18px; font-size:13px }
.cw-video-copy > span { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.cw-video-copy > span + span { color:var(--dsw-alias-label-secondary); font-size:12px; line-height:16px }
.cw-player { background:var(--dsw-alias-button-contrast-fill); border:none; padding:0; border-radius:12px; max-width:94vw; max-height:92dvh; overflow:hidden }
.cw-player::backdrop { background:color-mix(in srgb, var(--dsw-alias-label-primary) 45%, transparent) }
.cw-player video { display:block; max-width:94vw; max-height:90dvh; width:min(900px,94vw) }
.cw-player button { position:absolute; top:10px; right:10px; width:32px; height:32px; padding:0; border:none;
  border-radius:50%; cursor:pointer; font-size:21px; color:var(--dsw-alias-label-primary-foreground); background:var(--dsw-alias-button-primary-fill) }
.cw-ref { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; border:0; border-radius:8px; cursor:pointer;
  color:var(--dsw-alias-label-primary); background:var(--dsw-alias-interactive-bg-hover); font:inherit; font-size:12px; padding:5px 9px }
.cw-ref:disabled { cursor:wait; color:var(--dsw-alias-label-secondary) }
.cw-video-reads { font-size:12px; line-height:20px; color:var(--dsw-alias-label-secondary); min-width:0 }
.cw-video-reads summary { cursor:pointer }
.cw-video-reads button { border:0; background:none; color:var(--dsw-alias-state-business-primary); font:inherit; cursor:pointer; padding:2px 6px }
[data-chat-node-key]:has(> .cw-seek) { position:relative }
.cw-seek { position:absolute; cursor:pointer; background:transparent; border:0; padding:0; border-bottom:1px dotted var(--dsw-alias-state-business-primary) }
.cw-seek:hover { background:var(--dsw-alias-interactive-bg-hover) }
`

export function createVideoCard(React: typeof import('react'), chinese: () => boolean) {
  const { createElement: h, useState, useRef, useEffect } = React
  function Player({ name, src, start, close }: { name: string; src: string; start: number; close: () => void }) {
    const ref = useRef<HTMLDialogElement>(null)
    useEffect(() => {
      const dialog = ref.current!
      dialog.showModal()
      return () => { dialog.close() }
    }, [])
    return h('dialog', { ref, className: 'cw-player', 'aria-label': name, onClose: close,
      onClick: e => { e.stopPropagation(); if (e.target === e.currentTarget) close() },
      onKeyDown: e => { e.stopPropagation() } },
      h('video', { src, controls: true, autoPlay: true, playsInline: true,
        onLoadedMetadata: (e: SyntheticEvent<HTMLVideoElement>) => {
          if (start > 0) e.currentTarget.currentTime = Math.min(start, e.currentTarget.duration)
        } }),
      h('button', { type: 'button', onClick: close, 'aria-label': chinese() ? '关闭' : 'Close' }, '×'))
  }
  function Card({ name, source, size }: { name: string; source: File | string; size: string }) {
    const [url, setURL] = useState('')
    const [duration, setDuration] = useState(0)
    const [start, setStart] = useState<number | null>(null)
    useEffect(() => {
      setDuration(0)
      if (typeof source === 'string') { setURL(source); return }
      const object = URL.createObjectURL(source)
      setURL(object)
      return () => URL.revokeObjectURL(object)
    }, [source])
    return h(React.Fragment, null,
      h('button', { type: 'button', className: 'cw-video', title: name, disabled: !url,
        'aria-label': (chinese() ? '播放 ' : 'Play ') + name, onClick: e => { e.stopPropagation(); setStart(0) } },
        h('span', { className: 'cw-cover', 'aria-hidden': true },
          url && h('video', { src: url + '#t=0.05', preload: 'metadata', playsInline: true, muted: true,
            onLoadedMetadata: (e: SyntheticEvent<HTMLVideoElement>) => {
              const seconds = e.currentTarget.duration
              if (Number.isFinite(seconds)) setDuration(seconds)
            } }),
          h('svg', { viewBox: '0 0 24 24' }, h('path', { d: 'M9 6L19 12L9 18Z', fill: 'currentColor' }))),
        h('span', { className: 'cw-video-copy' }, h('span', null, name),
          h('span', null, [duration ? timeLabel(duration) : '', size].filter(Boolean).join(' · ')))),
      start !== null && url && h(Player, { name, src: url, start, close: () => setStart(null) }))
  }
  return { Card, Player }
}
