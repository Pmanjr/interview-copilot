import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { KeyStatus, SessionContext, Settings } from '@shared/types'
import { MAX_INSTRUCTIONS_CHARS } from '@shared/types'

export const DEFAULT_SETTINGS: Settings = {
  mode: 'interview',
  answerFormat: 'bullets',
  model: 'claude-haiku-5-5',
  autoAnswer: true,
  systemAudio: true,
  mic: false,
  whisperModel: 'base.en',
  language: 'en',
  silenceMs: 700,
  overlayOpacity: 0.85,
  overlayFontSize: 17,
  overlayBounds: { width: 560, height: 440 },
  hotkeys: {
    toggleOverlay: 'Control+Alt+H',
    manualAnswer: 'Control+Alt+A',
    screenAnswer: 'Control+Alt+S',
    toggleAuto: 'Control+Alt+T',
    clearAnswer: 'Control+Alt+C',
    scrollUp: 'Control+Alt+Up',
    scrollDown: 'Control+Alt+Down'
  }
}

const EMPTY_CONTEXT: SessionContext = { cv: null, jobDescription: '', instructions: '', docs: [] }

const file = (name: string): string => path.join(app.getPath('userData'), name)

function readJson<T>(name: string): Partial<T> {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8')) as Partial<T>
  } catch {
    return {}
  }
}

function writeJson(name: string, data: unknown): void {
  fs.mkdirSync(app.getPath('userData'), { recursive: true })
  fs.writeFileSync(file(name), JSON.stringify(data, null, 2), 'utf8')
}

export function loadSettings(): Settings {
  const saved = readJson<Settings>('settings.json')
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    overlayBounds: { ...DEFAULT_SETTINGS.overlayBounds, ...saved.overlayBounds },
    hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...saved.hotkeys }
  }
}

export function saveSettings(settings: Settings): void {
  writeJson('settings.json', settings)
}

export function loadContext(): SessionContext {
  return { ...EMPTY_CONTEXT, ...readJson<SessionContext>('context.json') }
}

export function saveContext(context: SessionContext): void {
  writeJson('context.json', {
    ...context,
    instructions: context.instructions.slice(0, MAX_INSTRUCTIONS_CHARS)
  })
}

// ---- API key ---------------------------------------------------------------
// The key is encrypted with the OS keystore (DPAPI on Windows) via safeStorage.
// It is only ever decrypted in the main process and is never sent to a renderer.

const KEY_FILE = 'api-key.bin'

export function setApiKey(key: string): void {
  const trimmed = key.trim()
  if (!trimmed) throw new Error('The key is empty.')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS encryption is not available, so the key cannot be stored safely.')
  }
  fs.mkdirSync(app.getPath('userData'), { recursive: true })
  fs.writeFileSync(file(KEY_FILE), safeStorage.encryptString(trimmed))
}

export function clearApiKey(): void {
  fs.rmSync(file(KEY_FILE), { force: true })
}

function storedKey(): string | null {
  try {
    if (!fs.existsSync(file(KEY_FILE))) return null
    return safeStorage.decryptString(fs.readFileSync(file(KEY_FILE))) || null
  } catch {
    return null
  }
}

/** Stored key first, then ANTHROPIC_API_KEY from the environment / .env (dev fallback). */
export function getApiKey(): string | null {
  return storedKey() ?? (process.env.ANTHROPIC_API_KEY?.trim() || null)
}

export function keyStatus(): KeyStatus {
  if (storedKey()) return { hasKey: true, source: 'stored' }
  if (process.env.ANTHROPIC_API_KEY?.trim()) return { hasKey: true, source: 'env' }
  return { hasKey: false, source: 'none' }
}
