import type { ComponentType } from 'react'
import { isVideoRead, record, type VideoRead } from '../shared/contracts.ts'
import { timeLabel, type Portal } from './video-card.ts'
import type { WebContext } from './adapter.ts'

interface Tail { sessionId: string; seq: number; turn: { turn: number; start?: { seq: number } } }
interface Seek { row: HTMLElement; label: string; seconds: number; left: number; top: number; width: number; height: number }

/** Inspect just this turn, not every past message on every new token. */
function readsFor(ctx: WebContext, { sessionId, seq, turn }: Tail): VideoRead[] {
  const entries = ctx.sessions?.binding(sessionId)?.eventSource.getSnapshot().entries
  if (!entries || !turn.start) return []
  const reads: VideoRead[] = []
  let lo = 0, hi = entries.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (entries[mid].event.seq < turn.start.seq) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < entries.length && entries[i].event.seq <= seq; ++i) {
    const event = entries[i].event
    if (event.type !== 'assistant/message') continue
    const message = record(record(event.data).message)
    const replay = record(record(message.source).replayState)
    const ranges = record(replay.response).codexWsVideoReads
    if (Array.isArray(ranges)) reads.push(...ranges.filter(isVideoRead))
  }
  return reads
}

/** Place focusable hit areas on timestamps without mutating React-owned Markdown or code. */
function timestamps(row: HTMLElement): Seek[] {
  const origin = row.getBoundingClientRect()
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
  const items: Seek[] = []
  for (let node = walker.nextNode(); node && items.length < 100; node = walker.nextNode()) {
    if (!node.parentElement?.closest('p, li, td, blockquote, h1, h2, h3, h4') ||
        node.parentElement.closest('code, pre, a, button, [hidden]')) continue
    for (const match of (node.nodeValue ?? '').matchAll(/(?<![\d:])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?![\d:])/g)) {
      const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3])
      const range = document.createRange()
      range.setStart(node, match.index!)
      range.setEnd(node, match.index! + match[0].length)
      for (const box of range.getClientRects()) {
        if (box.width && box.height) items.push({ row, seconds, label: match[0],
          left: box.left - origin.left, top: box.top - origin.top, width: box.width, height: box.height })
      }
    }
  }
  return items
}

export function registerVideoTimeline(ctx: WebContext, React: typeof import('react'), chinese: () => boolean, portal: Portal,
  Player: ComponentType<{ name: string; src: string; start: number; close: () => void }>, useEnabled: (id?: string) => boolean) {
  const { createElement: h, useLayoutEffect, useRef, useMemo, useState } = React
  function Timeline(props: Tail) {
    const { sessionId, seq, turn } = props
    const reads = useMemo(() => readsFor(ctx, props), [sessionId, seq, turn.start?.seq])
    const anchor = useRef<HTMLDetailsElement>(null)
    const [seeks, setSeeks] = useState<Seek[]>([])
    const [player, setPlayer] = useState<VideoRead | null>(null)
    useLayoutEffect(() => {
      const parent = anchor.current?.closest('[data-chat-node-key]')?.parentElement
      if (!parent || !reads.length) return
      const rows = parent.querySelectorAll<HTMLElement>(`[data-chat-turn="${turn.turn}"][data-chat-flow-kind="assistant-step"]`)
      const row = Array.from(rows).reverse().find(element => element.querySelector('p, li, td'))
      if (!row) return
      const update = () => setSeeks(timestamps(row))
      const resize = new ResizeObserver(update)
      resize.observe(row)
      return () => resize.disconnect()
    }, [turn.turn, reads])
    if (!reads.length) return null
    const multiple = reads.some(read => read.message !== reads[0].message || read.index !== reads[0].index)
    return h(React.Fragment, null,
      h('details', { className: 'cw-video-reads', ref: anchor },
        h('summary', null, chinese() ? `查看了 ${reads.length} 个视频片段` : `Video segments: ${reads.length}`),
        reads.map((r, i) => h('button', { type: 'button', key: i, title: r.name, onClick: () => setPlayer(r) },
          (multiple ? r.name + ' ' : '') + timeLabel(r.start) + ' – ' + timeLabel(r.end)))),
      seeks.map(({ row, seconds, label, ...style }, index) => {
        const read = reads.find(item => item.start <= seconds && seconds < item.end) ?? reads[0]
        return portal(h('button', { type: 'button', className: 'cw-seek', style, 'aria-label': read.name + ' ' + label,
          onClick: () => setPlayer({ ...read, start: seconds }) }), row, String(index))
      }),
      player && h(Player, { name: player.name, start: player.start, close: () => setPlayer(null),
        src: 'codex-ws/video?' + new URLSearchParams({ sessionId, message: player.message, index: String(player.index) }) }))
  }
  const name = 'conversation.chat.turnTail'
  ctx.slots.inject(name, () => ctx.slots.register<Tail>({ name, id: 'codex-ws-video-reads', order: 90 },
    props => useEnabled(props.sessionId) ? h(Timeline, props) : null))
}
