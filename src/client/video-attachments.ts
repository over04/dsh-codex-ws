import type { ComponentType } from 'react'
import { record, videoType } from '../shared/contracts.ts'
import type { ChatProps } from './progress.ts'
import type { WebContext } from './adapter.ts'
import { createVideoCard, videoStyles, type Portal } from './video-card.ts'
import { registerVideoTimeline } from './video-timeline.ts'
import { readVideoReference, videoFile, videoPaths } from './video-reference.ts'

interface Draft { id: string; kind: string; file: File }
interface Rail {
  sessionId?: string
  attachments: readonly Draft[]
  uploads: Record<string, { status: string } | undefined>
  canAcceptDrop: boolean
  onAddFiles(files: readonly File[], directories?: ReadonlySet<File>): void
  useInput(select: (s: { occurrences: readonly unknown[] }) => readonly unknown[]): readonly unknown[] | undefined
}
export interface RailEntry {
  options: { priority?: number }
  locale?: string
  component: ComponentType<Rail>
  inject?(sessionId: unknown): object
}
interface CardTarget { host: HTMLElement; name: string; source: File | string; size: string; id: string }

function sizeOf(element: Element) {
  const meta = element.children[1]?.lastElementChild?.textContent ?? ''
  const ext = element.getAttribute('title')?.split('.').at(-1)?.toUpperCase()
  return ext && meta.toUpperCase().startsWith(ext) ? meta.slice(ext.length).trimStart() : meta
}

function same(a: CardTarget[], b: CardTarget[]) {
  return a.length === b.length && a.every(({ host, source, size }, i) =>
    b[i].host === host && b[i].source === source && b[i].size === size)
}

export function registerVideoAttachments(ctx: WebContext, React: typeof import('react'), portal: Portal,
  chinese: () => boolean, useEnabled: (id?: string) => boolean) {
  const { slots } = ctx
  if (typeof slots?.entriesOfSlot !== 'function') return
  const { createElement: h, useState, useEffect, useRef, useLayoutEffect } = React
  const { Card, Player } = createVideoCard(React, chinese)
  registerVideoTimeline(ctx, React, chinese, portal, Player, useEnabled)
  const display = (cards: CardTarget[]) => cards.map(({ host, id, ...props }) => portal(h(Card, props), host, id))

  function Reference({ path, sessionId, add, disabled }: { path: string; sessionId: string; add: Rail['onAddFiles']; disabled: boolean }) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const active = useRef<AbortController | null>(null)
    useEffect(() => () => active.current?.abort(), [])
    const target = useRef({ add, disabled })
    target.current = { add, disabled }
    const zh = chinese()
    async function attach() {
      const controller = new AbortController()
      active.current = controller
      setError('')
      setBusy(true)
      try {
        const file = await readVideoReference(ctx, sessionId, path, controller.signal)
        if (!controller.signal.aborted && !target.current.disabled) target.current.add([file])
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error && error.message === 'size'
          ? (zh ? '视频超过 512 MB' : 'Video over 512 MB') : (zh ? '无法读取视频' : 'Cannot read video'))
      } finally { if (!controller.signal.aborted) setBusy(false) }
    }
    return h('button', { type: 'button', className: 'cw-ref', disabled: disabled || busy, onClick: attach, title: path },
      busy ? h('progress', { 'aria-label': zh ? '正在读取视频' : 'Reading video' })
        : (error || (zh ? '作为视频分析' : 'Analyze video')) + ' · ' + path.split(/[\\/]/).at(-1))
  }

  function DraftRail({ original, ...props }: Rail & { original: ComponentType<Rail> }) {
    const { attachments, uploads, canAcceptDrop, onAddFiles, sessionId } = props
    const references = props.useInput(s => s.occurrences) ?? []
    const anchor = useRef<HTMLSpanElement>(null)
    const [cards, setCards] = useState<CardTarget[]>([])
    const desktop = Reflect.has(globalThis, '__DSH_HOST_PATHS__')
    const intake = React.useCallback<Rail['onAddFiles']>((files, directories) => {
      onAddFiles(desktop ? files.map(f => directories?.has(f) ? f : videoFile(f)) : files, directories)
    }, [desktop, onAddFiles])
    useLayoutEffect(() => {
      const card = anchor.current?.closest<HTMLElement>('[data-composer-card]')
      if (!desktop || !canAcceptDrop || !card) return
      const pick = (event: Event) => {
        const input = event.target
        if (!(input instanceof HTMLInputElement) || input.type !== 'file') return
        const files = Array.from(input.files ?? [])
        if (!files.some(file => videoType(file.name))) return
        event.stopPropagation()
        input.value = ''
        intake(files)
      }
      const paste = (event: ClipboardEvent) => {
        const files = Array.from(event.clipboardData?.files ?? [])
        if (!files.some(file => videoType(file.name))) return
        event.preventDefault()
        event.stopPropagation()
        intake(files)
      }
      card.addEventListener('change', pick, true)
      card.addEventListener('paste', paste, true)
      return () => { card.removeEventListener('change', pick, true); card.removeEventListener('paste', paste, true) }
    }, [desktop, canAcceptDrop, intake])
    useLayoutEffect(() => {
      const next: CardTarget[] = []
      const root = anchor.current?.closest('[data-composer-card]')
      if (root && attachments.some(a => a.kind === 'file' && videoType(a.file.name))) {
        const hosts = Array.from(root.querySelectorAll<HTMLElement>('div[title]:has(> button)')).filter(el => videoType(el.title))
        for (const { file, id, kind } of attachments) {
          if (kind !== 'file' || !videoType(file.name)) continue
          const host = hosts.shift()
          if (!host || host.title !== file.name || uploads[id]?.status !== 'ready') continue
          next.push({ host, id, name: file.name, source: file, size: sizeOf(host) })
        }
      }
      setCards(prev => same(prev, next) ? prev : next)
    }, [attachments, uploads])
    const compact = attachments.every(a => a.kind === 'file') && attachments.some(a => videoType(a.file.name))
    return h(React.Fragment, null,
      h('span', { hidden: true, ref: anchor, className: compact ? 'cw-video-files' : undefined }), h('style', null, videoStyles),
      h(original, { ...props, onAddFiles: intake }), display(cards),
      sessionId && videoPaths(references).map(path => {
        if (attachments.some(a => a.file.name === path.split(/[\\/]/).at(-1))) return null
        return h(Reference, { key: sessionId + path, path, sessionId, add: intake, disabled: !canAcceptDrop })
      }))
  }

  function History({ sessionId, messageId }: { sessionId: string; messageId: string }) {
    return useEnabled(sessionId) ? h(HistoryCards, { sessionId, messageId }) : null
  }

  function HistoryCards({ sessionId, messageId }: { sessionId: string; messageId: string }) {
    const anchor = useRef<HTMLSpanElement>(null)
    const [cards, setCards] = useState<CardTarget[]>([])
    useLayoutEffect(() => {
      const row = anchor.current?.closest('[data-chat-node-key]')
      if (!row || !sessionId || !messageId) return
      const files = Array.from(row.querySelectorAll<HTMLElement>('[data-message-attachments] > span[title]')).filter(el => videoType(el.title))
      const next = files.map((host, index) => {
        const id = new URLSearchParams({ sessionId, message: messageId, index: String(index) }).toString()
        return { host, id, name: host.title, source: 'codex-ws/video?' + id, size: sizeOf(host) }
      })
      setCards(prev => same(prev, next) ? prev : next)
    }, [messageId, sessionId])
    return h(React.Fragment, null, h('span', { hidden: true, ref: anchor }), display(cards))
  }

  const rail = 'conversation.input.attachments'
  slots.inject(rail, () => {
    let dispose: (() => void) | undefined
    const install = () => {
      const base = slots.entriesOfSlot(rail).find(entry => entry.locale === 'conversation' && (entry.options.priority ?? 0) === 0)
      if (!base || dispose) return
      unsubscribe?.()
      dispose = slots.register<Rail>({ name: rail, priority: -1, locale: base.locale, inject: base.inject },
        props => useEnabled(props.sessionId) ? h(DraftRail, { ...props, original: base.component }) : h(base.component, props))
    }
    let unsubscribe: (() => void) | undefined
    install()
    if (!dispose) unsubscribe = slots.subscribe(rail, install)
    return () => { unsubscribe?.(); dispose?.() }
  })
  // Both releases supply the original prompt receipt in the message-source seat. Leave
  // the native user renderer (including its actions) and higher-priority source labels in place.
  const before = 'conversation.chat.user.before'
  slots.inject(before, () => slots.register<{ sessionId: string; matched: string }>({
    name: before, id: 'codex-ws-video', priority: 1000,
    select(owner) {
      const { rpcId } = record(record(owner).source)
      return typeof rpcId === 'string' ? 'request:' + rpcId : null
    },
  }, props => h(History, { sessionId: props.sessionId, messageId: props.matched })))

  const name = 'conversation.chat.node'
  const key = 'steering'
  slots.inject(name, () => {
    let dispose: (() => void) | undefined
    let unsubscribe: (() => void) | undefined
    const mount = () => {
      const base = slots.entriesOfSlot(name).find(e => e.options.key === key && e.locale === 'chat' && !e.options.priority)
      if (!base || dispose) return
      unsubscribe?.()
      dispose = slots.register<ChatProps>({ name, key, priority: -1, locale: base.locale, inject: base.inject }, props => {
        const { messageId } = props.node.data
        return h(React.Fragment, null, h(base.component, props),
          messageId && h(History, { sessionId: props.sessionId, messageId }))
      })
    }
    mount()
    if (!dispose) unsubscribe = slots.subscribe?.(name, mount)
    return () => { unsubscribe?.(); dispose?.() }
  })
}
