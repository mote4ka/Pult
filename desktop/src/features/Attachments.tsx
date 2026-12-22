import { FileText, Paperclip, X } from 'lucide-react'
import { ImageViewer } from './ImageViewer'
import { useEffect, useRef, useState } from 'react'
import { tr } from '../i18n'
import type { FilePreview, Upload } from '../state/attachments'
import './attachments.css'

export function PickFiles({ disabled, add }: { disabled: boolean, add: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  return <>
    <input hidden type="file" ref={input} multiple tabIndex={-1} aria-label={tr('Attachments')} onChange={event => {
      const files = Array.from(event.currentTarget.files ?? [])
      event.currentTarget.value = ''
      if (files.length) add(files)
    }} />
    <button className="icon attach-files" type="button" disabled={disabled}
      title={tr('Attach files') + ' · ' + tr('Choose PNG, JPEG, WebP, GIF, PDF, DOCX or UTF-8 text.')}
      aria-label={tr('Attach files')} onClick={() => input.current?.click()}><Paperclip /></button>
  </>
}

function DocumentPreview({ item, close }: { item: Extract<Upload, { kind: 'document' }>, close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="file-preview" ref={ref} aria-label={item.name} onCancel={close}
    onClick={e => { if (e.target === e.currentTarget) close() }}>
    <div><header><strong className="truncate">{item.name}</strong>
      <button type="button" className="icon" aria-label={tr('Close')} onClick={close}><X /></button>
    </header>
    <pre>{item.text}</pre>
    </div>
  </dialog>
}

export function Files({ items, remove, disabled, turn }: {
  turn?: number
  items?: (Upload | FilePreview)[], remove?: (index: number) => void, disabled?: boolean
}) {
  const [preview, show] = useState<FilePreview | Upload>()
  if (!items?.length) return null
  return <div className="file-strip" role="group" aria-label={tr('Attachments')}>
    {items.map((item, index) => {
      const thumbnail = 'thumbnail' in item ? item.thumbnail : undefined
      const label = <>{thumbnail ? <img src={thumbnail} alt="" loading="lazy" /> : <FileText />}
        <span className="truncate">{item.name}</span></>
      return <div key={index} className={'file-chip' + (thumbnail ? ' photo' : '')}>
        {thumbnail || 'text' in item
          ? <button className="plain file-open" type="button" onClick={() => show(item)} title={item.name}
            aria-label={tr('Preview') + ' · ' + item.name}>{label}</button>
          : <div className="file-open" title={item.name}>{label}</div>}
        {remove && <button className="icon file-remove" disabled={disabled} type="button"
          title={tr('Remove {0}', item.name)} aria-label={tr('Remove {0}', item.name)}
          onClick={() => remove(index)}><X /></button>}
      </div>
    })}
    {preview && items.includes(preview) && ('text' in preview
      ? <DocumentPreview item={preview} close={() => show(undefined)} />
      : <ImageViewer item={preview} turn={turn} close={() => show(undefined)} />)}
  </div>
}
