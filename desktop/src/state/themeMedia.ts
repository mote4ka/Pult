import { tr } from '../i18n'
const types = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm']
export const mediaAccept = types.join(',')
const unsupported = () => tr("Could not read the background. Choose a different image or video.")

export async function inspectMedia(file: Blob) {
  if (file.size > 64 * 1024 * 1024) throw Error(tr("Backgrounds cannot exceed 64 MiB."))
  if (!file.size || !types.includes(file.type)) throw Error(unsupported())
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const tag = String.fromCharCode(...head)
  const valid = {
    'image/jpeg': tag.startsWith('\xff\xd8\xff'),
    'image/png': tag.startsWith('\x89PNG\r\n\x1a\n'),
    'image/gif': /^GIF8[79]a/.test(tag),
    'image/webp': tag.startsWith('RIFF') && tag.endsWith('WEBP'),
    'video/mp4': tag.slice(4, 8) === 'ftyp',
    'video/webm': tag.startsWith('\x1a\x45\xdf\xa3'),
  }
  if (!valid[file.type as keyof typeof valid]) throw Error(unsupported())
  const url = URL.createObjectURL(file)
  const source = file.type.startsWith('video/') ? document.createElement('video') : new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(Error(unsupported()))
      const timer = setTimeout(fail, 12000)
      const done = (w: number, h: number) => {
        clearTimeout(timer)
        if (!w || !h || w * h > 32_000_000) reject(Error(tr("Choose a background up to 32 megapixels.")))
        else resolve()
      }
      source.onerror = () => { clearTimeout(timer); fail() }
      if (source instanceof HTMLVideoElement) {
        source.muted = true
        source.playsInline = true
        source.onloadeddata = () => done(source.videoWidth, source.videoHeight)
      } else source.onload = () => done(source.naturalWidth, source.naturalHeight)
      source.src = url
    })
  } finally {
    URL.revokeObjectURL(url)
    source.removeAttribute('src')
    if (source instanceof HTMLVideoElement) source.load()
  }
}

// Only local keys go into preferences. Commit the file before publishing its key.
function transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open('pult-wallpapers', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('files')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('files', mode)
        const request = action(tx.objectStore('files'))
        tx.oncomplete = () => resolve(request.result)
        tx.onabort = () => reject(tx.error)
      } catch (e) { reject(e) }
      finally { db.close() }
    }
  })
}
export async function storeMedia(file: Blob) {
  const id = crypto.randomUUID()
  try {
    await transaction('readwrite', store => store.put(file.slice(0, file.size, file.type), id))
    return id
  } catch { throw Error(tr("Could not save the background. Check available disk space.")) }
}

export async function readMedia(id: string): Promise<Blob> {
  const file = await transaction('readonly', store => store.get(id))
  if (!(file instanceof Blob) || !types.includes(file.type)) throw Error(unsupported())
  return file
}

export function discardMedia(id: string) {
  void transaction('readwrite', store => store.delete(id)).catch(() => {})
}
