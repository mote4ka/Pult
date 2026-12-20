import { useLayoutEffect, useRef } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react'

type Props = {
  className: string, label: string, children: ReactNode, style?: CSSProperties,
  trigger: RefObject<HTMLButtonElement | null>, close: () => void,
}

export function Popup({ className, children, trigger, close, label, style }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = panel.current!
    const selected = node.querySelector<HTMLButtonElement>('button[aria-pressed=true]:enabled')
    ;(selected ?? node.querySelector<HTMLButtonElement>('button:enabled'))?.focus()
  }, [label])

  function navigate(e: KeyboardEvent<HTMLDivElement>) {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.stopPropagation()
      if (e.key === 'Escape') e.preventDefault()
      trigger.current?.focus()
      close()
      return
    }
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const index = items.findIndex(item => item === document.activeElement)
    const last = items.length - 1
    const next = { Home: 0, End: last, ArrowUp: index <= 0 ? last : index - 1,
      ArrowDown: index >= last ? 0 : index + 1 }[e.key]
    if (next !== undefined) {
      e.preventDefault()
      items[next]?.focus()
    }
  }

  return <div ref={panel} role="group" aria-label={label} className={'popup ' + className}
    style={style} onKeyDown={navigate}>{children}</div>
}
