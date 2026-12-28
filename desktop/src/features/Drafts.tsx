import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, CircleAlert, Copy, FilePenLine, HardDrive, LockKeyhole, Paperclip, Trash2, X } from 'lucide-react'
import { tr } from '../i18n'
import type { DraftBook } from '../state/drafts'
import type { Draft } from '../state/attachments'
import type { DraftTarget } from '../state/draftAccess'
import type { Routing } from '../state/routing'
import type { Snapshot } from '../ipc/workspace'
import { useStreams } from '../state/streams'
import './drafts.css'

function statusOf(status: DraftTarget['status']) {
  switch (status) {
    case 'saved': return { Icon: HardDrive, label: tr('Text saved on this device') }
    case 'memory': return { Icon: LockKeyhole, label: tr('In memory until you quit') }
    case 'files': return { Icon: Paperclip, label: tr('Files stay in memory') }
    case 'error': return { Icon: CircleAlert, label: tr('Could not save draft') }
  }
}

export function DraftMark() {
  return <span className="draft-mark" title={tr('Draft')} aria-label={tr('Draft')} role="img"><FilePenLine /></span>
}

export function DraftIndicator({ draftKey, draft, book, open }: {
  draftKey: string, draft: Draft, book: DraftBook, open: () => void,
}) {
  if (!draft.text && !draft.files.length && !draft.preparing) return null
  const status = book.status(draftKey, draft)
  const { Icon, label } = statusOf(status)
  return <button type="button" className="icon draft-indicator" data-state={status}
    title={label} aria-label={label + ' · ' + tr('Manage drafts')} onClick={open}><Icon /></button>
}

type Action = { key: string, kind: 'discard' | 'files' | 'switch' }

export function DraftsDialog({ book, entries, routing, data, busy, open, close }: {
  book: DraftBook, entries: DraftTarget[], routing: Routing, data: Snapshot, busy: boolean,
  open: (item: DraftTarget) => Promise<boolean>, close: () => void,
}) {
  const box = useRef<HTMLDialogElement>(null)
  const [action, confirm] = useState<Action>()
  const [opening, wait] = useState<string>()
  const [copied, mark] = useState<string>()
  const [error, fail] = useState('')
  const jobs = useStreams(s => s.jobs)
  const locked = busy || !!opening
  const hidden = book.drafts.length - entries.length
  useEffect(() => {
    const dialog = box.current!
    const opener = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [])

  async function visit(item: DraftTarget) {
    wait(item.key)
    fail('')
    try {
      if (!await open(item)) fail(tr('Cannot open this draft. Check the original account and chat.'))
    } catch { fail(tr('Cannot open this draft. Check the original account and chat.')) }
    finally { wait(undefined); confirm(undefined) }
  }
  async function copy(item: DraftTarget) {
    fail('')
    try {
      await navigator.clipboard.writeText(item.draft.text)
      mark(item.key)
    } catch { fail(tr('Could not copy')) }
  }

  return <dialog className="draft-manager" ref={box} aria-labelledby="drafts-title" onCancel={event => {
    event.preventDefault()
    if (locked) return
    if (action) confirm(undefined)
    else close()
  }}>
    <div className="draft-heading">
      <div>
        <h2 id="drafts-title">{tr('Drafts')}</h2>
        <small>{book.enabled ? tr('Text is saved locally without encryption.') : tr('In memory until you quit')}</small>
      </div>
      <button type="button" className="icon" aria-label={tr('Close')} disabled={locked} onClick={close}><X /></button>
    </div>
    {book.error && <div className="draft-problem" role="alert">
      {tr('Could not save draft')}
      <button className="plain" disabled={locked || Object.values(jobs).some(Boolean)} onClick={() => book.retry()}>{tr('Retry')}</button>
    </div>}
    {error && <p className="warning" role="alert">{error}</p>}
    <div className="draft-list">
      {!book.hasContent && <p role="status">{tr('No drafts left')}</p>}
      {entries.map(item => {
        const { key, draft, project, chat, profile, account, status } = item
        const title = chat ? chat.title || tr('New chat') : tr('Local Codex chat')
        const { label, Icon } = statusOf(status)
        const route = project && routing.resolve(project, data.profiles, chat)
        const switching = route && (route.current.id !== profile.id || route.current.identity !== account.identity)
        const job = jobs[item.id]
        const currentAction = action?.key === key ? action.kind : undefined
        const canOpen = !chat?.archived && (!switching || (account.ready && !job))
        const actionLabel = tr('Open draft in {0} · {1}', title, profile.name)
        return <section className="draft-item" key={key} aria-label={title}>
          <div className="draft-top">
            <div className="min-w-0">
              <small className="block truncate">{[project?.name, profile.name, chat?.archived && tr('Archive')].filter(Boolean).join(' · ')}</small>
              <strong className="block truncate" title={title}>{title}</strong>
            </div>
            <small className="draft-state" data-state={status}><Icon />{label}</small>
          </div>
          {draft.text && <div className="draft-excerpt" dir="auto">{draft.text}</div>}
          {draft.preparing && <small>{tr('Preparing files…')}</small>}
          {draft.files.length > 0 && <small className="draft-files"><Paperclip />
            <span className="truncate">{draft.files.map(file => file.name).join(' · ')}</span>
          </small>}
          {currentAction ? <div className="draft-options">
            <span>{currentAction === 'discard' ? tr('Remove this draft and its attachments?') :
              currentAction === 'files' ? tr('Remove the attachments and keep the text?') :
              tr('Use {0} in this project without changing the pinned account?', profile.name)}</span>
            <button type="button" className="plain" disabled={locked} onClick={() => confirm(undefined)}>{tr('Cancel')}</button>
            {currentAction !== 'switch'
              ? <button className="draft-delete" disabled={locked || !!job?.steering} onClick={() => {
                if (currentAction === 'files') book.put(key, { ...draft, files: [], issue: undefined })
                else book.discardActive(key)
                confirm(undefined)
                mark(undefined)
                box.current?.querySelector<HTMLButtonElement>('.draft-heading button')?.focus()
              }}>{currentAction === 'files' ? tr('Remove attachments') : tr('Discard draft')}</button>
              : <button className="primary" disabled={locked || !canOpen} onClick={() => void visit(item)}>{tr('Switch')}</button>}
          </div> : <div className="draft-options">
            <button type="button" className="icon" title={tr('Discard draft')} aria-label={tr('Discard draft')}
              disabled={locked || !!job?.steering} onClick={() => confirm({ key, kind: 'discard' })}><Trash2 /></button>
            {!!draft.text && draft.files.length > 0 && <button className="plain" disabled={locked || !!job?.steering || !!draft.preparing}
              onClick={() => confirm({ key, kind: 'files' })}>{tr('Remove attachments')}</button>}
            {draft.text && <button type="button" className="plain" disabled={locked} onClick={() => void copy(item)}>
              {copied === key ? <><Check />{tr('Copied')}</> : <><Copy />{tr('Copy text')}</>}
            </button>}
            <button type="button" className="plain draft-open" disabled={locked || !canOpen}
              aria-label={actionLabel} title={actionLabel}
              onClick={() => switching ? confirm({ key, kind: 'switch' }) : void visit(item)}>
              {opening === key ? tr('Checking…') : tr('Open chat')}<ArrowUpRight />
            </button>
          </div>}
        </section>
      })}
      {hidden > 0 && <p className="draft-hidden"><LockKeyhole />{tr('Hidden drafts · {0}. Check the original sign-in and project access.', hidden)}</p>}
    </div>
  </dialog>
}
