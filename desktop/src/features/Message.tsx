import { locale, statusText, tr, useLanguage } from '../i18n'
import { Fragment, lazy, memo, Suspense, useMemo, useState } from 'react'
import { splitTimeline } from '../state/timeline'
import { Check, Copy } from 'lucide-react'
import Markdown, { type Components } from 'react-markdown'
import { letterBlocks, Lettering } from './Lettering'
import gfm from 'remark-gfm'
import { effortName } from './ModelPicker'
import type { Turn } from '../ipc/workspace'

import { copyItem, useMenu } from './ContextMenu'
import { AnswerLink, answerUrl } from './AnswerLink'
import { ImageBrowser, SentImages } from './AgentImages'
import { Files } from './Attachments'
import { TurnDetails } from './TokenDetails'
import { duration, FileChanges, Steps, tokenCount } from './Activity'

const MathMarkdown = lazy(() => import('./MathMarkdown'))

function CopyText({ value, label }: { value: string, label: string }) {
  const [status, set] = useState('')
  return <button className="icon copy" title={status || label} aria-label={status || label} onClick={async () => {
    try {
      await navigator.clipboard.writeText(value)
      set(tr("Copied"))
    } catch { set(tr("Could not copy")) }
    setTimeout(() => set(''), 1800)
  }}>{status === tr("Copied") ? <Check /> : <Copy />}</button>
}

export function Answer({ text, project, animate = false }: { text: string, project?: string, animate?: boolean }) {
  const components = useMemo<Components>(() => ({
    ...(animate && letterBlocks),
    img: ({ alt }) => <span>{alt}</span>,
    a: ({ href, children }) => <AnswerLink key={href} href={href} project={project}>{children}</AnswerLink>,
    table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
    pre: ({ node, children }) => {
      const code = node?.children[0]
      const raw = code?.type === 'element' && code.children[0]?.type === 'text' ? code.children[0].value : ''
      const lang = code?.type === 'element' ? String(code.properties.className ?? '').replace('language-', '') : ''
      return <div className="code-block"><div><span>{lang || tr("Code")}</span>
        <CopyText value={raw} label={tr("Copy code")} /></div><pre>{children}</pre></div>
    },
  }), [animate, project])
  const plain = <Markdown skipHtml urlTransform={answerUrl} remarkPlugins={[gfm]} components={components}>{text}</Markdown>
  const formulas = /\$[^$]+\$|\\[([]|```math/.test(text)
  return <div className="prose"><Lettering end={animate ? text.length : 0}>
    {formulas ? <Suspense fallback={plain}><MathMarkdown text={text} components={components} /></Suspense> : plain}
  </Lettering></div>
}

export const Message = memo(function Message({ turn: t, name, running, project }: { turn: Turn, project?: string, name: string, running?: boolean }) {
  useLanguage()
  const menu = useMenu()
  const timeline = splitTimeline(t)
  const question = timeline?.text ?? t.text
  return <article onContextMenu={e => (t.text || t.answer) && menu(e, tr("Message actions"), [
    ...(t.text ? [copyItem(tr("Copy question"), t.text)] : []),
    ...(t.answer ? [copyItem(tr("Copy reply"), t.answer)] : []),
  ])}>
    <Files items={timeline?.attachments ?? t.attachments} turn={t.id} />
    {question && <div className="question" title={new Date(t.created).toLocaleString(locale)}>{question}</div>}
    {t.context && <details><summary>{tr("Shared context")}</summary><p>{t.context}</p></details>}
    <div className="answer">
      <ImageBrowser steps={t.steps}>
        {timeline?.replies.map((reply, index, list) => <Fragment key={index}>
          <Steps steps={t.steps?.slice(list[index - 1]?.after ?? 0, reply.after)} />
          <div className="follow-up">
            <Files items={reply.attachments} turn={t.id} />
            {reply.text && <div className="question">{reply.text}</div>}
          </div>
        </Fragment>)}
        <Steps steps={timeline ? t.steps?.slice(timeline.replies.at(-1)?.after) : t.steps} />
      </ImageBrowser>
      <FileChanges steps={t.steps} />
      <SentImages steps={t.steps} deliveries={t.deliveries} />
      {t.answer && <Answer project={project} text={t.answer} />}
      {!running && t.state !== 'done' && <p className="warning">{statusText(t.error) || tr("Incomplete reply")}</p>}
      <div className="answer-meta">
        {t.answer && <CopyText value={t.answer} label={tr("Copy reply")} />}
        <small>{[name, t.model, t.effort && effortName(t.effort)].filter(Boolean).join(' · ')}</small>
        {t.elapsed != null && <small className="task-stats" title={tr("Duration and token count reported by Codex, including input context")}>
          <time>{duration(t.elapsed)}</time>{t.timeline?.helperUsage && ' · ' + tr('Main chat')}{t.tokens != null ? ' · ' + tokenCount(t.tokens) : tr(" · Token count unavailable")}
        </small>}
      </div>
      {!running && <TurnDetails turn={t} />}
    </div>
  </article>
})
