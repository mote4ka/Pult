import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react'

type Props = {
  className: string, label: string, children: ReactNode, style?: CSSProperties,
  menu?: boolean, trigger: RefObject<HTMLElement | null>, close: () => void,
}

export function Popup({ className, children, trigger, close, label, style, menu }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = panel.current!
    if (menu) {
      const { width, height } = node.getBoundingClientRect()
      node.style.left = Math.max(6, Math.min(Number(style?.left), window.innerWidth - width - 6)) + 'px'
      node.style.top = Math.max(6, Math.min(Number(style?.top), window.innerHeight - height - 6)) + 'px'
    }
    const selected = node.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled,button[aria-checked=true]:enabled')
    ;(node.querySelector<HTMLInputElement>('input[type=range]') ?? selected ?? node.querySelector<HTMLButtonElement>('button:enabled'))?.focus()
  }, [label, menu, style?.left, style?.top])

  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Tab' && panel.current?.querySelector('input[type=range]')) {
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:enabled, input:enabled'))
      const next = items[items.indexOf(document.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1)]
      if (next) { e.preventDefault(); next.focus(); return }
    }
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.stopPropagation()
      if (e.key === 'Escape') e.preventDefault()
      trigger.current?.focus()
      close()
      return
    }
    if (e.target instanceof HTMLInputElement) return
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = items.findIndex(item => item === document.activeElement)
    const last = items.length - 1
    const grid = panel.current?.classList.contains('number-menu')
    const step = grid ? 4 : 1
    const next = { Home: 0, End: last, ArrowUp: (index - step + items.length) % items.length,
      ArrowDown: (index + step) % items.length,
      ArrowLeft: grid ? (index <= 0 ? last : index - 1) : undefined,
      ArrowRight: grid ? (index >= last ? 0 : index + 1) : undefined }[e.key]
    if (next !== undefined) {
      e.preventDefault()
      items[next]?.focus()
    }
  }

  return <div ref={panel} role={menu ? 'menu' : 'group'} aria-label={label} className={'popup ' + className}
    style={style} onKeyDown={navigate}>{children}</div>
}
