import { type IpcRendererEvent, contextBridge, ipcRenderer } from 'electron'
import type { Api, AppEvent } from '@shared/types'

// The only surface renderers get. The API key goes one way (into the main
// process) and nothing here can read it back.
const api: Api = {
  snapshot: () => ipcRenderer.invoke('app:snapshot'),
  onEvent: (cb) => {
    const handler = (_e: IpcRendererEvent, evt: AppEvent): void => cb(evt)
    ipcRenderer.on('evt', handler)
    return () => ipcRenderer.removeListener('evt', handler)
  },

  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),
  setApiKey: (key) => ipcRenderer.invoke('key:set', key),
  clearApiKey: () => ipcRenderer.invoke('key:clear'),

  updateContext: (patch) => ipcRenderer.invoke('context:update', patch),
  pickDocument: (kind) => ipcRenderer.invoke('context:pick', kind),
  removeDocument: (kind, index) => ipcRenderer.invoke('context:remove', kind, index),

  startSession: () => ipcRenderer.invoke('session:start'),
  endSession: () => ipcRenderer.invoke('session:end'),
  sendAudio: (channel, pcm) => ipcRenderer.send('audio:chunk', channel, pcm),
  reportAudio: (report) => ipcRenderer.send('audio:report', report),

  manualAnswer: () => ipcRenderer.invoke('answer:manual'),
  screenAnswer: () => ipcRenderer.invoke('answer:screen'),
  chat: (text) => ipcRenderer.invoke('answer:chat', text),
  clearAnswer: () => ipcRenderer.invoke('answer:clear'),

  listSessions: () => ipcRenderer.invoke('sessions:list'),
  readSession: (id) => ipcRenderer.invoke('sessions:read', id),
  openSessionsFolder: () => ipcRenderer.invoke('sessions:openFolder'),

  toggleOverlay: () => ipcRenderer.invoke('overlay:toggle'),
  overlayBounds: () => ipcRenderer.invoke('overlay:bounds'),
  overlayResize: (width, height) => ipcRenderer.send('overlay:resize', width, height),
  overlayMove: (bounds) => ipcRenderer.send('overlay:move', bounds)
}

contextBridge.exposeInMainWorld('api', api)
