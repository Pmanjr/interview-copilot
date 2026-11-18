import { useSyncExternalStore } from 'react'
import type { AppEvent, AppSnapshot } from '@shared/types'

/** The main-process snapshot plus a little view state. */
export interface AppState extends AppSnapshot {
  /** The answer on display, or null after "clear". */
  currentAnswerId: string | null
}

let state: AppState | null = null
const listeners = new Set<() => void>()
const scrollListeners = new Set<(dir: 1 | -1) => void>()

function set(next: AppState): void {
  state = next
  for (const l of listeners) l()
}

function apply(s: AppState, evt: AppEvent): AppState {
  switch (evt.type) {
    case 'settings':
      return { ...s, settings: evt.settings, hotkeyErrors: evt.hotkeyErrors }
    case 'context':
      return { ...s, context: evt.context }
    case 'key':
      return { ...s, key: evt.key }
    case 'status':
      return { ...s, status: evt.status }
    case 'session':
      return { ...s, session: evt.session, partials: { interviewer: '', me: '' } }
    case 'reset':
      return { ...s, transcript: [], answers: [], partials: { interviewer: '', me: '' }, currentAnswerId: null }
    case 'partial':
      return { ...s, partials: { ...s.partials, [evt.channel]: evt.text } }
    case 'final':
      return { ...s, transcript: [...s.transcript, evt.entry] }
    case 'answer:start':
      return { ...s, answers: [...s.answers, evt.answer], currentAnswerId: evt.answer.id }
    case 'answer:delta':
      return { ...s, answers: s.answers.map((a) => (a.id === evt.id ? { ...a, text: a.text + evt.delta } : a)) }
    case 'answer:end':
      return { ...s, answers: s.answers.map((a) => (a.id === evt.answer.id ? evt.answer : a)) }
    case 'answer:clear':
      return { ...s, currentAnswerId: null }
    case 'answer:scroll':
      return s
  }
}

export async function initStore(): Promise<void> {
  window.api.onEvent((evt) => {
    if (evt.type === 'answer:scroll') {
      for (const l of scrollListeners) l(evt.dir)
      return
    }
    if (state) set(apply(state, evt))
  })
  const snap = await window.api.snapshot()
  set({ ...snap, currentAnswerId: snap.answers.at(-1)?.id ?? null })
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useApp(): AppState {
  const s = useSyncExternalStore(subscribe, () => state)
  if (!s) throw new Error('Store used before initStore()')
  return s
}

export function onScroll(cb: (dir: 1 | -1) => void): () => void {
  scrollListeners.add(cb)
  return () => scrollListeners.delete(cb)
}
