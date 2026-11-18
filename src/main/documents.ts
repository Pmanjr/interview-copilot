import { type BrowserWindow, dialog } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import mammoth from 'mammoth'
import pdfParse from 'pdf-parse/lib/pdf-parse.js'
import type { DocRef } from '@shared/types'

const FILTERS = {
  cv: [{ name: 'CV (PDF or Word)', extensions: ['pdf', 'docx'] }],
  doc: [{ name: 'Documents (PDF, TXT, Markdown)', extensions: ['pdf', 'txt', 'md'] }]
}

function tidy(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export async function extractText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase()
  const data = await fs.readFile(filePath)
  if (ext === '.pdf') return tidy((await pdfParse(data)).text)
  if (ext === '.docx') return tidy((await mammoth.extractRawText({ buffer: data })).value)
  if (ext === '.txt' || ext === '.md') return tidy(data.toString('utf8'))
  throw new Error(`Unsupported file type: ${ext || 'unknown'}`)
}

/** Opens a file picker and returns the extracted text, or null if cancelled. */
export async function pickDocument(win: BrowserWindow, kind: 'cv' | 'doc'): Promise<DocRef | null> {
  const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: FILTERS[kind] })
  if (res.canceled || !res.filePaths[0]) return null
  const filePath = res.filePaths[0]
  const text = await extractText(filePath)
  if (!text) {
    throw new Error('No text could be extracted. If this is a scanned PDF, export a text-based one.')
  }
  return { name: path.basename(filePath), text }
}
