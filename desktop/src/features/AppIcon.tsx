import { createContext, useContext, useEffect } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import standard from '../../src-tauri/icons/128x128.png'
import festive from '../../src-tauri/icons/winter.png'
import transparent from '../../src-tauri/icons/transparent.png'

export const WinterIcon = createContext(false)

export function AppIcon({ size, sidebar }: { size: number, sidebar?: boolean }) {
  const winter = useContext(WinterIcon)
  return <img className={sidebar ? 'brand-mark' : undefined} alt="" draggable={false}
    src={winter ? festive : sidebar ? transparent : standard} width={size} height={size} />
}

export function useWindowIcon(winter: boolean) {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel=icon]')
    if (link) link.href = winter ? festive : standard
    if (isTauri()) void invoke('set_winter_icon', { winter }).catch(() => { /* Keep the bundled icon. */ })
  }, [winter])
}
