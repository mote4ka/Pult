import { useState, type ReactNode } from 'react'
import { defaultUrlTransform, type UrlTransform } from 'react-markdown'
import { File, FileVideo, FolderOpen, Play } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { statusText, tr } from '../i18n'
import { copyItem, useMenu } from './ContextMenu'

const web = /^https?:\/\//i

// Only anchor destinations reach our button. Never put a file: URL in the WebView.
export const answerUrl: UrlTransform = (url, key, node) => {
  if (key !== 'href' || node.tagName !== 'a' || web.test(url)) return defaultUrlTransform(url)
  let path: string
  try {
    path = decodeURIComponent(url.replace(/#L\d+(?:C\d+)?(?:-L?\d+)?$/i, '')).replaceAll('\\', '/')
  } catch { return '' }
  if (/^file:\/\/[a-z]:\//i.test(path)) path = path.slice(7)
  else if (/^file:/i.test(path)) {
    if (!/^file:(?:\/\/(?:localhost)?\/|\/(?!\/)|[a-z]:\/)/i.test(path)) return ''
    path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, '')
  }
  path = path.replace(/^\/(?=[a-z]:\/)/i, '').replace(/^\.\//, '')
  const tail = path.replace(/^[a-z]:\//i, '')
  if (!tail || path.startsWith('//') || tail.includes(':') || /[<>"|?*#]/.test(tail) ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(path) || path.split('/').some(p => p === '..' || p === '.')) return ''
  return path
}

type Props = { href?: string, project?: string, children?: ReactNode }

export function AnswerLink({ href, project, children }: Props) {
  if (!href) return <span>{children}</span>
  if (web.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
  return <LocalLink path={href} project={project}>{children}</LocalLink>
}

function LocalLink({ path, project, children }: Omit<Props, 'href'> & { path: string }) {
  const menu = useMenu()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const copy = copyItem(tr('Copy file path'), path)
  const Icon = /\.(mp4|mov|avi|mkv|webm|m4v|wmv|mpg|mpeg)$/i.test(path) ? FileVideo :
    /\.(exe|bat|cmd)$/i.test(path) ? Play : File

  async function open(reveal = false) {
    if (busy) return
    setBusy(true)
    setNotice('')
    try {
      if (project) await invoke('open_local_link', { project, path, reveal })
      else {
        await copy.run()
        setNotice(tr('Copied'))
      }
    } catch (error) {
      setNotice(typeof error === 'string' ? statusText(error) :
        project ? tr('Could not open this local file.') : tr('Could not copy'))
    } finally { setBusy(false) }
  }

  return <>
    <button className="local-link" type="button" disabled={busy}
      title={project ? path : copy.text + ' · ' + path}
      onClick={() => void open()} onContextMenu={e => menu(e, tr('Local file'), project ? [
        { text: tr('Open containing folder'), icon: FolderOpen, run: () => open(true) }, copy,
      ] : [copy])}>
      <Icon aria-hidden="true" />{children || path}
    </button>
    {notice && <small className="link-notice" role="status">{notice}</small>}
  </>
}
