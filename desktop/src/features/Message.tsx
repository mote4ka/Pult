import { lazy, memo, Suspense, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import { letterBlocks, Lettering } from './Lettering'
import gfm from 'remark-gfm'
import { effortName } from './ModelPicker'
import type { Turn } from '../ipc/workspace'

import { copyItem, useMenu } from './ContextMenu'
import { duration, Steps, tokenCount } from './Activity'

const MathMarkdown = lazy(() => import('./MathMarkdown'))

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
  const components: Components = {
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
  }
  const plain = <Markdown skipHtml remarkPlugins={[gfm]} components={components}>{text}</Markdown>
  const formulas = /\$[^$]+\$|\\[([]|```math/.test(text)
  return <div className="prose"><Lettering end={animate ? text.length : 0}>
    {formulas ? <Suspense fallback={plain}><MathMarkdown text={text} components={components} /></Suspense> : plain}
  </Lettering></div>
}

export const Message = memo(function Message({ turn: t, name }: { turn: Turn, name: string }) {
  const menu = useMenu()
  return <article onContextMenu={e => menu(e, 'Действия с сообщением', [
    copyItem('Копировать вопрос', t.text),
    ...(t.answer ? [copyItem('Копировать ответ', t.answer)] : []),
  ])}>
    <div className="question" title={new Date(t.created).toLocaleString('ru')}>{t.text}</div>
    {t.context && <details><summary>Переданный контекст</summary><p>{t.context}</p></details>}
    <div className="answer">
      <Steps steps={t.steps} />
      {t.answer && <Answer text={t.answer} />}
      {t.state !== 'done' && <p className="warning">{t.error || 'Неполный ответ'}</p>}
      <div className="answer-meta">
        {t.answer && <CopyText value={t.answer} label="Копировать ответ" />}
        <small>{[name, t.model, t.effort && effortName(t.effort)].filter(Boolean).join(' · ')}</small>
        {t.elapsed != null && <small className="task-stats" title="Время выполнения и токены по данным Codex, включая входной контекст">
          <time>{duration(t.elapsed)}</time>{t.tokens ? ' · ' + tokenCount(t.tokens) : ' · Токены недоступны'}
        </small>}
      </div>
    </div>
  </article>
})
