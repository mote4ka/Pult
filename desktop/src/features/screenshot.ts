import { invoke, isTauri } from '@tauri-apps/api/core'
import { tr } from '../i18n'

export function canSelectScreen() {
  return /^Mac/.test(navigator.platform) && isTauri()
}

// WebKit may expose an image as a paste item without populating files.
// Never read the system clipboard outside the user's paste event.
export function pastedFiles(data: DataTransfer) {
  if (data.files?.length) return Array.from(data.files)
  return Array.from(data.items ?? []).flatMap(item => {
    if (item.kind !== 'file' || !item.type.startsWith('image/')) return []
    const file = item.getAsFile()
    return file ? [file] : []
  })
}

export async function selectScreen(): Promise<File[]> {
  let png: ArrayBuffer
  try {
    png = await invoke<ArrayBuffer>('capture_screenshot')
  } catch (error) {
    if (error === 'Choose files up to 16 MiB each.') throw Error(tr(error))
    throw Error(tr('Could not take a screenshot. Allow screen recording for Pult in macOS Privacy & Security or paste an image with ⌘V.'))
  }
  if (png.byteLength === 0) return []
  const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')
  return [new File([png], tr('Screenshot') + ' ' + stamp + '.png', { type: 'image/png' })]
}
