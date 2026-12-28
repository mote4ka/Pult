import { tr } from '../i18n'
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ClipboardPaste, Copy, Link2, Scissors, TextSelect } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Popup } from './Popup'
import './context-menu.css'

type Item = { text: string, icon?: LucideIcon, checked?: boolean, run: () => unknown, disabled?: boolean, danger?: boolean, separate?: boolean }
type Open = (event: ReactMouseEvent, label: string, items: Item[]) => void
const MenuContext = createContext<Open>(() => {})
export const useMenu = () => useContext(MenuContext)

export function copyItem(text: string, value: string, icon = Copy): Item {
  return { text, icon, run: () => navigator.clipboard.writeText(value) }
}

// Capture selection before the menu takes focus. Keep edits in the native undo buffer.
function editorItems(field: HTMLTextAreaElement | HTMLInputElement): Item[] {
  const start = field.selectionStart ?? 0
  const end = field.selectionEnd ?? 0
  const old = field.value
  const selected = old.slice(start, end)
  const composer = field.dataset.filePaste
  async function paste() {
    if (composer && navigator.clipboard.read) {
      const items = await navigator.clipboard.read().catch(() => [])
      const files: File[] = []
      for (const item of items) {
        const mime = item.types.find(type => /^image\/(png|jpeg|webp|gif)$/.test(type))
        if (mime) files.push(new File([await item.getType(mime)], 'clipboard-' + (files.length + 1) + '.' + mime.split('/')[1], { type: mime }))
      }
      if (!field.isConnected || field.dataset.filePaste !== composer || field.disabled) return
      if (files.length) {
        field.dispatchEvent(new CustomEvent('pult-files', { detail: files }))
        return
      }
    }
    const value = await navigator.clipboard.readText()
    if (value && field.dataset.filePaste === composer) insert(value)
  }
  function insert(value: string) {
    if (!field.isConnected || field.disabled || field.readOnly || field.value !== old) return
    field.focus()
    field.setSelectionRange(start, end)
    if (field.maxLength >= 0) value = value.slice(0, Math.max(0, field.maxLength - old.length + selected.length))
    if (!value && start === end) return
    if (document.execCommand?.(value ? 'insertText' : 'delete', false, value)) return
    field.setRangeText(value, start, end, 'end')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const items = [{ ...copyItem(tr("Copy"), selected), disabled: !selected }]
  return [
    ...items,
    ...field.readOnly ? [] : [
      { text: tr("Cut"), icon: Scissors, disabled: !selected, run: async () => { await navigator.clipboard.writeText(selected); insert('') } },
      { text: tr("Paste"), icon: ClipboardPaste, run: paste },
    ],
    { text: tr("Select all"), icon: TextSelect, separate: true, run: () => { field.focus(); field.select() } },
  ]
}

type Panel = { label: string, items: Item[], left: number, top: number, parent: HTMLElement }
export function ContextMenus({ children }: { children: ReactNode }) {
  const [panel, setPanel] = useState<Panel>()
  const [error, fail] = useState(false)
  const trigger = useRef<HTMLElement | null>(null)
  const show = useCallback((e: MouseEvent, anchor: HTMLElement, label: string, items: Item[]) => {
    const rect = anchor.getBoundingClientRect()
    const atCursor = e.type === 'contextmenu' && (e.clientX !== 0 || e.clientY !== 0)
    trigger.current = anchor
    fail(false)
    setPanel({ label, items, left: atCursor ? e.clientX : rect.left, top: atCursor ? e.clientY : rect.bottom,
      parent: anchor.closest('dialog[open]') ?? document.body })
  }, [])
  const open = useCallback<Open>((e, label, items) => {
    e.stopPropagation()
    e.preventDefault()
    const target = e.currentTarget as HTMLElement
    const anchor = target.matches('button') ? target : target.querySelector<HTMLElement>('button:enabled') ?? target
    show(e.nativeEvent, anchor, label, items)
  }, [show])

  useEffect(() => {
    function context(e: MouseEvent) {
      e.preventDefault()
      if (!(e.target instanceof Element)) return
      const target = e.target.closest<HTMLElement>('input, textarea, a, pre, .context-menu') ?? e.target
      if (!(target instanceof HTMLElement) || target.closest('.context-menu')) return
      if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && target.selectionStart !== null) {
        e.stopPropagation()
        if (!target.disabled && target.type !== 'password') show(e, target, tr("Editing"), editorItems(target))
        return
      }
      const items: Item[] = []
      const selected = window.getSelection()
      if (selected?.toString() && selected.containsNode(target, true)) items.push(copyItem(tr("Copy selection"), selected.toString()))
      if (target instanceof HTMLAnchorElement) items.push(copyItem(tr("Copy link"), target.href, Link2))
      if (target.tagName === 'PRE') items.push(copyItem(tr("Copy code"), target.textContent ?? ''))
      if (items.length) {
        e.stopPropagation()
        show(e, target, tr("Copy options"), items)
      }
    }
    const hide = () => setPanel(undefined)
    const outside = (e: Event) => { if (!(e.target as Element)?.closest?.('.context-menu')) hide() }
    // Streaming chat panes scroll independently of the button that opened the menu.
    const scrolled = (e: Event) => {
      if (e.target === document || (e.target instanceof Element && e.target.contains(trigger.current))) hide()
    }
    document.addEventListener('contextmenu', context, true)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', hide)
    window.addEventListener('blur', hide)
    return () => {
      document.removeEventListener('contextmenu', context, true)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', hide)
      window.removeEventListener('blur', hide)
    }
  }, [show])
  const numeric = panel?.items.every(item => item.checked !== undefined)
  return <MenuContext.Provider value={open}>
    {children}
    {panel && createPortal(<Popup trigger={trigger} close={() => setPanel(undefined)} label={panel.label}
      className={numeric ? "context-menu number-menu" : "context-menu"} menu style={{ top: panel.top, left: panel.left }}>
      {numeric && <div role="presentation" className="number-label">{panel.label}</div>}
      {panel.items.map(({ text, icon: Icon, checked, run, disabled, danger, separate }) =>
        <button key={text} className={'plain' + (danger ? ' destructive' : '') + (separate ? ' separated' : '')}
          type="button" role={checked === undefined ? "menuitem" : "menuitemradio"} aria-checked={checked} disabled={disabled} onClick={async () => {
            trigger.current?.focus({ preventScroll: true })
            try { await run(); setPanel(current => current === panel ? undefined : current) }
            catch { fail(true) }
          }}>{Icon && <Icon />}{text}</button>)}
      {error && <small className="warning" role="alert">{tr("Action unavailable. Check permissions.")}</small>}
    </Popup>, panel.parent)}
  </MenuContext.Provider>
}
