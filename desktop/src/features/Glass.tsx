import { lazy, Suspense } from 'react'
import type { SavedTheme } from '../state/themes'

const LiquidGlass = lazy(() => import('./LiquidGlass'))

export function Glass(props: { theme: SavedTheme, placement: string }) {
  return <Suspense fallback={null}><LiquidGlass {...props} /></Suspense>
}
