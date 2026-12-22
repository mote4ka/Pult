import { Children, createContext, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'

// Keep grapheme clusters intact. Only the newest text gets animated DOM nodes.
const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
export function Letters({ text, limit = 48, preview = false }: { text: string, limit?: number, preview?: boolean }) {
  if (!segmenter || limit <= 0) return text
  const head = Math.max(text.length - limit - 24, 0)
  const tail = Array.from(segmenter.segment(text.slice(head))).filter(s => head + s.index >= text.length - limit)
  if (!tail.length) return text
  return <>{text.slice(0, head + tail[0]!.index)}{tail.map(({ index, segment }, n) =>
    <span key={index + head} className="letter" style={{ animationDelay: (preview ? n * 32 : n * 2) + 'ms' }}>{segment}</span>)}</>
}

const Cursor = createContext(0)

function Block({ node, children }: ExtraProps & { children?: ReactNode }) {
  const end = useContext(Cursor)
  const tag = node?.tagName
  const Tag = tag === 'li' || tag === 'strong' || tag === 'em' ? tag : 'p'
  const limit = end && 48 - (end - (node?.position?.end.offset ?? 0))
  if (limit <= 0) return <Tag>{children}</Tag>
  const parts = Children.toArray(children)
  const last = parts.at(-1)
  if (typeof last === 'string') parts[parts.length - 1] = <Letters key="tail" text={last} limit={limit} />
  return <Tag>{parts}</Tag>
}

export const letterBlocks = { p: Block, li: Block, strong: Block, em: Block }

export function Lettering({ end, children }: { end: number, children: ReactNode }) {
  const [rest, setRest] = useState(-1)
  useEffect(() => {
    if (!end) return
    const timeout = setTimeout(() => setRest(end), 800)
    return () => clearTimeout(timeout)
  }, [end])
  return <Cursor.Provider value={end === rest ? 0 : end}>{children}</Cursor.Provider>
}
