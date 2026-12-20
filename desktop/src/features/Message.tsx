import { memo, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import Markdown from 'react-markdown'
import { letterBlocks, Lettering } from './Lettering'
import gfm from 'remark-gfm'
import { effortName } from './ModelPicker'
import type { Turn } from '../ipc/workspace'

function CopyText({ value, label }: { value: string, label: string }) {
  const [status, set] = useState('')
  return <button className="icon copy" title={status || label} aria-label={status || label} onClick={async () => {
    try {
      await navigator.clipboard.writeText(value)
      set('Скопировано')
    } catch { set('Не удалось скопировать') }
    setTimeout(() => set(''), 1800)
  }}>{status === 'Скопировано' ? <Check /> : <Copy />}</button>
}

export function Answer({ text, animate = false }: { text: string, animate?: boolean }) {
  return <div className="prose"><Lettering end={animate ? text.length : 0}><Markdown skipHtml remarkPlugins={[gfm]} components={{
    ...(animate && letterBlocks),
    img: ({ alt }) => <span>{alt}</span>,
    a: ({ href, children }) => href && /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
    table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
    pre: ({ node, children }) => {
      const code = node?.children[0]
      const raw = code?.type === 'element' && code.children[0]?.type === 'text' ? code.children[0].value : ''
      const lang = code?.type === 'element' ? String(code.properties.className ?? '').replace('language-', '') : ''
      return <div className="code-block"><div><span>{lang || 'Код'}</span>
        <CopyText value={raw} label="Копировать код" /></div><pre>{children}</pre></div>
    },
  }}>{text}</Markdown></Lettering></div>
}

export const Message = memo(function Message({ turn: t, name }: { turn: Turn, name: string }) {
  return <article>
    <div className="question" title={new Date(t.created).toLocaleString('ru')}>{t.text}</div>
    {t.context && <details><summary>Переданный контекст</summary><p>{t.context}</p></details>}
    <div className="answer">
      {t.answer && <Answer text={t.answer} />}
      {t.state !== 'done' && <p className="warning">{t.error || 'Неполный ответ'}</p>}
      <div className="answer-meta">
        {t.answer && <CopyText value={t.answer} label="Копировать ответ" />}
        <small>{[name, t.model, t.effort && effortName(t.effort)].filter(Boolean).join(' · ')}</small>
      </div>
    </div>
  </article>
})
