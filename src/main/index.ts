import 'dotenv/config'
import { BrowserWindow, app, desktopCapturer, globalShortcut, ipcMain, screen, session, shell } from 'electron'
import path from 'node:path'
import {
  type AppEvent,
  type AppSnapshot,
  type AudioReport,
  type Bounds,
  type Channel,
  HOTKEY_ACTIONS,
  type HotkeyAction,
  MAX_INSTRUCTIONS_CHARS,
  type Pill,
  type SessionContext,
  type Settings,
  type StatusPills
} from '@shared/types'
import { pickDocument } from './documents'
import { Engine } from './engine'
import { listSessions, readSessionMarkdown, saveSession, sessionsDir } from './sessions'
import { Sidecar } from './sidecar'
import * as store from './store'

const DEV_URL = process.env.ELECTRON_RENDERER_URL
const OVERLAY_MIN = { width: 320, height: 160 }

let mainWin: BrowserWindow | null = null
let overlayWin: BrowserWindow | null = null
let settings: Settings
let context: SessionContext
let hotkeyErrors: HotkeyAction[] = []
let audioPill: Pill = { level: 'off', text: 'Off' }
let sidecar: Sidecar
let engine: Engine

function broadcast(evt: AppEvent): void {
  for (const win of [mainWin, overlayWin]) {
    if (win && !win.isDestroyed()) win.webContents.send('evt', evt)
  }
}

function pills(): StatusPills {
  return { audio: audioPill, stt: sidecar.pill, api: engine.pill }
}
const broadcastStatus = (): void => broadcast({ type: 'status', status: pills() })

function snapshot(): AppSnapshot {
  return {
    settings,
    context,
    key: store.keyStatus(),
    status: pills(),
    session: engine.session,
    transcript: engine.transcript,
    answers: engine.answers,
    partials: engine.partials,
    hotkeyErrors
  }
}

// ---- settings and hotkeys --------------------------------------------------

function updateSettings(patch: Partial<Settings>): void {
  const hotkeysChanged = patch.hotkeys !== undefined
  settings = { ...settings, ...patch }
  store.saveSettings(settings)
  if (hotkeysChanged) registerHotkeys()
  sidecar.configure({ model: settings.whisperModel, language: settings.language, silenceMs: settings.silenceMs })
  broadcast({ type: 'settings', settings, hotkeyErrors })
}

function toggleOverlay(): void {
  if (!overlayWin || overlayWin.isDestroyed()) return
  if (overlayWin.isVisible()) overlayWin.hide()
  else overlayWin.showInactive()
}

/**
 * Grabs the display the cursor is on as a PNG. The overlay is excluded from
 * capture (content protection), so it never appears in its own screenshot.
 */
async function captureScreen(): Promise<string> {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const width = display.size.width * display.scaleFactor
  const height = display.size.height * display.scaleFactor
  // Cap the long edge: enough for code to stay readable, small enough to upload fast.
  const scale = Math.min(1, 2000 / Math.max(width, height))
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: Math.round(width * scale), height: Math.round(height * scale) }
  })
  const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0]
  if (!source || source.thumbnail.isEmpty()) throw new Error('Screen capture returned no image')
  return source.thumbnail.toPNG().toString('base64')
}

async function screenAnswer(): Promise<void> {
  if (overlayWin && !overlayWin.isVisible()) overlayWin.showInactive()
  try {
    const t0 = Date.now()
    const image = await captureScreen()
    console.log(`[screen] captured in ${Date.now() - t0} ms, ${Math.round((image.length * 0.75) / 1024)} kB`)
    void engine.answer('screen', { image })
  } catch (err) {
    console.error('[screen] capture failed:', err)
  }
}

const hotkeyHandlers: Record<HotkeyAction, () => void> = {
  toggleOverlay,
  manualAnswer: () => {
    if (overlayWin && !overlayWin.isVisible()) overlayWin.showInactive()
    void engine.answer('manual')
  },
  screenAnswer: () => void screenAnswer(),
  toggleAuto: () => updateSettings({ autoAnswer: !settings.autoAnswer }),
  clearAnswer: () => engine.clear(),
  scrollUp: () => broadcast({ type: 'answer:scroll', dir: -1 }),
  scrollDown: () => broadcast({ type: 'answer:scroll', dir: 1 })
}

function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  hotkeyErrors = []
  for (const action of HOTKEY_ACTIONS) {
    const accelerator = settings.hotkeys[action]
    if (!accelerator) continue
    let ok = false
    try {
      ok = globalShortcut.register(accelerator, hotkeyHandlers[action])
    } catch {
      ok = false
    }
    if (!ok) hotkeyErrors.push(action)
  }
}

// ---- windows ---------------------------------------------------------------

function loadPage(win: BrowserWindow, page: 'index.html' | 'overlay.html'): void {
  if (DEV_URL) void win.loadURL(`${DEV_URL}/${page}`)
  else void win.loadFile(path.join(__dirname, '../renderer', page))
}

function forwardConsole(win: BrowserWindow, label: string): void {
  if (!DEV_URL) return
  win.webContents.on('console-message', (event) => {
    if (event.level === 'warning' || event.level === 'error') console.log(`[${label}] ${event.message}`)
  })
}

const webPreferences = {
  preload: path.join(__dirname, '../preload/index.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: false,
  // Audio capture runs in the main window and must keep going while it is minimised.
  backgroundThrottling: false
}

function createMainWindow(): void {
  mainWin = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 860,
    minHeight: 560,
    title: 'Interview Copilot',
    backgroundColor: '#0f1115',
    autoHideMenuBar: true,
    webPreferences
  })
  // Like the overlay, keep the main window (CV, transcript) out of screen shares.
  mainWin.setContentProtection(true)
  forwardConsole(mainWin, 'main-window')
  loadPage(mainWin, 'index.html')
  mainWin.on('closed', () => {
    mainWin = null
    app.quit()
  })
}

function overlayBounds(): Bounds {
  const saved = settings.overlayBounds
  const width = Math.max(saved.width, OVERLAY_MIN.width)
  const height = Math.max(saved.height, OVERLAY_MIN.height)
  const onScreen =
    saved.x !== undefined &&
    saved.y !== undefined &&
    screen.getAllDisplays().some((d) => {
      const a = d.workArea
      return saved.x! >= a.x - 50 && saved.x! < a.x + a.width - 50 && saved.y! >= a.y && saved.y! < a.y + a.height - 50
    })
  if (onScreen) return { x: saved.x, y: saved.y, width, height }
  const area = screen.getPrimaryDisplay().workArea
  return { x: area.x + area.width - width - 24, y: area.y + 24, width, height }
}

let overlaySaveTimer: NodeJS.Timeout | null = null
/** Remembers where the overlay is, shortly after it stops moving or resizing. */
function persistOverlayBounds(): void {
  if (overlaySaveTimer) clearTimeout(overlaySaveTimer)
  overlaySaveTimer = setTimeout(() => {
    if (!overlayWin || overlayWin.isDestroyed()) return
    settings = { ...settings, overlayBounds: overlayWin.getBounds() }
    store.saveSettings(settings)
  }, 400)
}

function createOverlay(): void {
  overlayWin = new BrowserWindow({
    ...overlayBounds(),
    minWidth: OVERLAY_MIN.width,
    minHeight: OVERLAY_MIN.height,
    frame: false,
    transparent: true,
    // Transparent windows can't use the native resize border on Windows;
    // the overlay has its own resize grip instead.
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    title: 'Interview Copilot Overlay',
    webPreferences
  })
  overlayWin.setAlwaysOnTop(true, 'screen-saver')
  // Excludes this window from screen capture and screen sharing.
  overlayWin.setContentProtection(true)
  forwardConsole(overlayWin, 'overlay')
  loadPage(overlayWin, 'overlay.html')

  overlayWin.on('moved', persistOverlayBounds)
  overlayWin.on('resized', persistOverlayBounds)
  overlayWin.on('closed', () => {
    overlayWin = null
  })
}

// ---- IPC -------------------------------------------------------------------

function registerIpc(): void {
  ipcMain.handle('app:snapshot', () => snapshot())

  ipcMain.handle('settings:update', (_e, patch: Partial<Settings>) => updateSettings(patch))

  ipcMain.handle('key:set', (_e, key: string) => {
    try {
      store.setApiKey(String(key))
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
    broadcast({ type: 'key', key: store.keyStatus() })
    engine.refreshPill()
    return { ok: true }
  })
  ipcMain.handle('key:clear', () => {
    store.clearApiKey()
    broadcast({ type: 'key', key: store.keyStatus() })
    engine.refreshPill()
  })

  const setContext = (next: SessionContext): void => {
    context = next
    store.saveContext(context)
    broadcast({ type: 'context', context })
  }
  ipcMain.handle('context:update', (_e, patch: Partial<SessionContext>) => {
    const next = { ...context }
    if (typeof patch.jobDescription === 'string') next.jobDescription = patch.jobDescription
    if (typeof patch.instructions === 'string') next.instructions = patch.instructions.slice(0, MAX_INSTRUCTIONS_CHARS)
    setContext(next)
  })
  ipcMain.handle('context:pick', async (_e, kind: 'cv' | 'doc') => {
    if (!mainWin) return { ok: false, error: 'No window' }
    try {
      const doc = await pickDocument(mainWin, kind)
      if (!doc) return { ok: true }
      setContext(kind === 'cv' ? { ...context, cv: doc } : { ...context, docs: [...context.docs, doc] })
      return { ok: true }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  })
  ipcMain.handle('context:remove', (_e, kind: 'cv' | 'doc', index?: number) => {
    setContext(
      kind === 'cv' ? { ...context, cv: null } : { ...context, docs: context.docs.filter((_d, i) => i !== index) }
    )
  })

  ipcMain.handle('session:start', () => {
    if (engine.session.active) return
    sidecar.reset()
    engine.start()
    overlayWin?.showInactive()
  })
  ipcMain.handle('session:end', () => {
    if (!engine.session.active) return {}
    const data = engine.end()
    sidecar.reset()
    const saved = saveSession({ ...data, mode: settings.mode, model: settings.model })
    return { saved: saved ?? undefined }
  })

  ipcMain.on('audio:chunk', (_e, channel: Channel, data: ArrayBuffer | Uint8Array) => {
    if (!engine.session.active) return
    const pcm = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    sidecar.sendAudio(channel === 'me' ? 'me' : 'interviewer', pcm)
  })
  ipcMain.on('audio:report', (_e, report: AudioReport) => {
    const on = [report.system === 'on' ? 'System' : null, report.mic === 'on' ? 'Mic' : null].filter(Boolean)
    if (report.error) audioPill = { level: 'error', text: report.error }
    else if (on.length) audioPill = { level: 'ok', text: on.join(' + ') }
    else audioPill = { level: 'off', text: 'Off' }
    broadcastStatus()
  })

  ipcMain.handle('answer:manual', () => void engine.answer('manual'))
  ipcMain.handle('answer:screen', () => void screenAnswer())
  ipcMain.handle('answer:chat', (_e, text: string) => void engine.answer('chat', { chatText: String(text) }))
  ipcMain.handle('answer:clear', () => engine.clear())

  ipcMain.handle('sessions:list', () => listSessions())
  ipcMain.handle('sessions:read', (_e, id: string) => readSessionMarkdown(String(id)))
  ipcMain.handle('sessions:openFolder', () => void shell.openPath(sessionsDir()))

  ipcMain.handle('overlay:toggle', () => toggleOverlay())
  ipcMain.handle('overlay:bounds', () => overlayWin?.getBounds() ?? settings.overlayBounds)
  ipcMain.on('overlay:resize', (_e, width: number, height: number) => {
    if (!overlayWin || overlayWin.isDestroyed()) return
    const b = overlayWin.getBounds()
    overlayWin.setBounds({
      x: b.x,
      y: b.y,
      width: Math.max(OVERLAY_MIN.width, Math.round(width)),
      height: Math.max(OVERLAY_MIN.height, Math.round(height))
    })
    persistOverlayBounds()
  })
  // The overlay is dragged by hand from the renderer: the native drag region
  // does not work on this transparent, non-resizable window on Windows.
  ipcMain.on('overlay:move', (_e, b: Required<Bounds>) => {
    if (!overlayWin || overlayWin.isDestroyed()) return
    overlayWin.setBounds({
      x: Math.round(b.x),
      y: Math.round(b.y),
      width: Math.max(OVERLAY_MIN.width, Math.round(b.width)),
      height: Math.max(OVERLAY_MIN.height, Math.round(b.height))
    })
    persistOverlayBounds()
  })
}

// ---- app -------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore()
      mainWin.focus()
    }
  })

  void app.whenReady().then(() => {
    settings = store.loadSettings()
    context = store.loadContext()

    // getDisplayMedia() in the renderer resolves to system audio loopback (WASAPI),
    // which captures whatever plays on the default output: speakers or headphones.
    session.defaultSession.setDisplayMediaRequestHandler((_request, callback) => {
      desktopCapturer
        .getSources({ types: ['screen'] })
        .then((sources) => callback({ video: sources[0], audio: 'loopback' }))
        .catch((err) => {
          console.error('[audio] loopback request failed:', err)
          callback({})
        })
    })
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
      callback(permission === 'media' || permission === 'display-capture')
    })

    sidecar = new Sidecar({ model: settings.whisperModel, language: settings.language, silenceMs: settings.silenceMs })
    engine = new Engine({
      settings: () => settings,
      context: () => context,
      apiKey: store.getApiKey,
      emit: broadcast,
      onPill: () => {
        if (sidecar && engine) broadcastStatus()
      }
    })
    sidecar.on('status', broadcastStatus)
    sidecar.on('partial', (channel, text) => engine.onPartial(channel, text))
    sidecar.on('final', (final) => engine.onFinal(final))

    registerIpc()
    registerHotkeys()
    createMainWindow()
    createOverlay()
    void sidecar.start()
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    sidecar?.stop()
  })
  app.on('window-all-closed', () => app.quit())
}
