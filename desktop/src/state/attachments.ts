import { tr } from '../i18n'
import type { MessageKey } from '../i18n'

export type Upload =
  | { kind: 'document', name: string, text: string }
  | { kind: 'image', name: string, data: string, thumbnail: string, large?: string }
export type FilePreview = { name: string, thumbnail?: string, key?: string, data?: string }
type Composer = { text: string, files: Upload[], fresh?: boolean }
export type Draft = Composer & { saved?: Composer[], preparing?: boolean, issue?: string, restored?: boolean }

export const blankDraft: Draft = { text: '', files: [] }
export const hasDraft = (draft: Draft) => !!(draft.text.trim() || draft.files.length || draft.preparing || draft.saved?.length)
const mib = 1024 * 1024
const unsupported = 'Choose PNG, JPEG, WebP, GIF, PDF, DOCX or UTF-8 text.'
const invalid = 'Invalid or oversized attachment.'
class FileError extends Error {
  constructor(key: MessageKey) { super(tr(key)) }
}

function bytes(file: Blob): Promise<Uint8Array> {
  const reader = new FileReader()
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = reader.onabort = () => reject(new FileError(invalid))
    reader.readAsArrayBuffer(file)
  })
}

async function image(file: File): Promise<Upload> {
  const bitmap = await createImageBitmap(file)
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 40_000_000) throw new FileError(invalid)
    function resize(limit: number, quality?: number) {
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, limit / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new FileError(invalid)
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      // Preserve crisp text on small screenshots. Re-encoding drops the original metadata.
      if (!quality && file.type === 'image/png' && canvas.width * canvas.height < 2_500_000) {
        const png = canvas.toDataURL('image/png')
        if (png.length < 2 * mib) return png
      }
      return canvas.toDataURL('image/jpeg', quality ?? 0.92)
    }
    // Keep a readable, bounded JPEG for the viewer. The original and the
    // model input are never copied into Pult's history or backups.
    const data = resize(2048)
    let large: string | undefined
    if (Math.max(bitmap.width, bitmap.height) > 224) {
      for (const limit of [1920, 1440, 1024, 640]) {
        const jpeg = resize(limit, limit > 1024 ? .88 : .8)
        if (jpeg.length <= 4 * Math.floor(512 * 1024 / 3)) {
          large = jpeg
          break
        }
      }
    }
    return { kind: 'image', name: file.name, data, thumbnail: resize(224, .72), large }
  } finally { bitmap.close() }
}

function decode(data: Uint8Array) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (/[\x00-\x08\x0e-\x1f]/.test(text)) throw new Error()
    return text
  } catch { throw new FileError(unsupported) }
}

async function docx(data: Uint8Array) {
  const { Unzip, UnzipInflate } = await import('fflate')
  let xml = ''
  let total = 0
  let found = false
  const unzip = new Unzip(entry => {
    if (entry.name !== 'word/document.xml' || found) return
    found = true
    if ((entry.originalSize ?? 0) > 4 * mib) throw new FileError(invalid)
    const decoder = new TextDecoder('utf-8', { fatal: true })
    entry.ondata = (err, chunk, last) => {
      if (err) throw new FileError(invalid)
      total += chunk.byteLength
      if (total > 4 * mib) throw new FileError(invalid)
      xml += decoder.decode(chunk, { stream: !last })
    }
    entry.start()
  })
  unzip.register(UnzipInflate)
  for (let offset = 0; offset < data.length; offset += 4096) {
    unzip.push(data.subarray(offset, offset + 4096), offset + 4096 >= data.length)
  }
  if (!found || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw new FileError(invalid)
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new FileError(invalid)
  return Array.from(doc.getElementsByTagNameNS('*', 'p'), p =>
    Array.from(p.getElementsByTagNameNS('*', 't'), t => t.textContent).join('')).join('\n')
}

async function pdfPages(data: Uint8Array) {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default
  const task = pdfjs.getDocument({ data, useWorkerFetch: false, useWasm: false, disableFontFace: true, enableXfa: false })
  try {
    const doc = await task.promise
    if (doc.numPages > 100) throw new FileError('Use a PDF of up to 100 pages.')
    const pages:string[]=[]
    let total=0
    for (let i = 1; i <= doc.numPages; i++) {
      let text=''
      const page = await doc.getPage(i)
      const content = await page.getTextContent()
      for (const item of content.items) {
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ')
        if (total+text.length > 100_000) throw new FileError('Documents exceed 100,000 characters.')
      }
      pages.push(text)
      total+=text.length+1
      page.cleanup()
    }
    return pages
  } finally { await task.destroy() }
}

export async function studyPages(file: File) {
  if(file.size>16*mib)throw new FileError('Choose files up to 16 MiB each.')
  if(!file.size || !/\.pdf$/i.test(file.name))throw new FileError(invalid)
  const pages=await pdfPages(await bytes(file))
  if(!pages.some(page=>page.trim()))throw new FileError('No readable text. For scans, attach an image.')
  return pages
}

async function prepare(file: File): Promise<Upload> {
  if (file.size > 16 * mib) throw new FileError('Choose files up to 16 MiB each.')
  if (!file.size || !file.name.trim() || file.name.length > 255 || /[/\\\x00-\x1f]/.test(file.name)) throw new FileError(invalid)
  if (/^image\/(png|jpeg|webp|gif)$/.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
    return image(file)
  }
  const raw = await bytes(file)
  const text = /\.pdf$/i.test(file.name) || file.type === 'application/pdf' ? (await pdfPages(raw)).join('\n')+'\n'
    : /\.docx$/i.test(file.name) ? await docx(raw) : decode(raw)
  if (!text.trim()) throw new FileError('No readable text. For scans, attach an image.')
  if (text.includes('\0')) throw new FileError(invalid)
  return { kind: 'document', name: file.name, text }
}

// Batches are atomic. Never send a subset if one selection failed to decode.
export async function prepareFiles(existing: Upload[], files: File[]) {
  if (existing.length + files.length > 6) throw new FileError('Add up to 6 files per message.')
  const result = existing.slice()
  for (const file of files) {
    try {
      result.push(await prepare(file))
      if (result.reduce((n, item) => n + (item.kind === 'document' ? item.text.length : 0), 0) > 100_000)
        throw new FileError('Documents exceed 100,000 characters.')
      if (result.reduce((n, item) => n + (item.kind === 'image' ? item.data.length : 0), 0) > 8 * mib)
        throw new FileError('Images exceed 6 MiB after resizing.')
    } catch (error) {
      throw new Error(file.name + ' · ' + (error instanceof FileError ? error.message : tr(invalid)))
    }
  }
  return result
}
