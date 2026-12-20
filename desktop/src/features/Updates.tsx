import { useCallback, useEffect, useRef, useState } from 'react'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { ArrowDownToLine, RefreshCw } from 'lucide-react'
import { useStreams } from '../state/streams'
import { useWorkspace } from '../state/workspace'
import mark from '../../mark.svg'

const interval = 6 * 60 * 60 * 1000
type Progress = { stage: 'download', percent: number } | { stage: 'verify' | 'backup' | 'install' }
const label = (version: string) => version.replace('-beta.', ' · Бета ')
export const currentBuild = label(import.meta.env.VITE_PULT_VERSION)

export function useUpdates(automatic: boolean) {
  const [available, setAvailable] = useState<string | null>(null)
  const [checked, setChecked] = useState<Date>()
  const [checking, setChecking] = useState(false)
  const [progress, setProgress] = useState<Progress>()
  const [error, setError] = useState('')
  const active = useRef(false)
  const last = useRef(0)
  const check = useCallback(async () => {
    if (active.current) return
    active.current = true
    last.current = Date.now()
    setChecking(true)
    setError('')
    try {
      const version = await invoke<string | null>('check_update')
      setAvailable(version)
      setChecked(new Date())
    } catch (e) {
      setError(typeof e === 'string' ? e : 'Не удалось проверить обновления. Попробуйте ещё раз.')
    } finally {
      active.current = false
      setChecking(false)
    }
  }, [])

  useEffect(() => {
    if (!automatic || !isTauri()) return
    function due() {
      if (!document.hidden && Date.now() - last.current >= interval) void check()
    }
    const initial = setTimeout(due, 8000)
    const timer = setInterval(due, 60_000)
    document.addEventListener('visibilitychange', due)
    return () => {
      clearTimeout(initial)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', due)
    }
  }, [automatic, check])

  async function install() {
    if (active.current || !available) return
    active.current = true
    setError('')
    setProgress({ stage: 'download', percent: 0 })
    const progress = new Channel<Progress>()
    progress.onmessage = setProgress
    try {
      await invoke('install_update', { expectedVersion: available, progress })
    } catch (e) {
      setError(typeof e === 'string' ? e : 'Не удалось установить обновление. Повторите попытку.')
    } finally {
      progress.onmessage = () => {}
      active.current = false
      setProgress(undefined)
    }
  }
  return { available, checking, checked, error, progress, check, install }
}
export type Updates = ReturnType<typeof useUpdates>

function stageName(progress: Progress) {
  switch (progress.stage) {
    case 'download': return progress.percent ? `Загружено ${progress.percent}%` : 'Загружаю обновление…'
    case 'verify': return 'Проверяю подпись пакета…'
    case 'backup': return 'Создаю резервную копию…'
    case 'install': return 'Устанавливаю обновление…'
  }
}

export function UpdatePanel({ updates, drafts, signingIn }: {
  updates: Updates, drafts: boolean, signingIn: boolean,
}) {
  const { available, checked, checking, progress, error, check, install } = updates
  const running = useStreams(s => Object.values(s.jobs).some(Boolean))
  const busy = useWorkspace(s => s.busy)
  const blocked = running || signingIn || busy ? 'Дождитесь завершения активных операций.' :
    drafts || document.querySelector('.compose .attachment') ? 'Сначала отправьте или уберите черновики и вложения во всех чатах.' : ''
  return <section className="update-panel">
    <div className="update-version">
      <img src={mark} width={42} height={42} alt="" />
      <div><h4>Pult</h4><small>Версия {currentBuild}</small></div>
      <button disabled={checking || !!progress} onClick={() => void check()}><RefreshCw />Проверить</button>
    </div>
    <div role="status">
      <strong>{progress ? stageName(progress) : checking ? 'Проверяю обновления…' :
        available ? 'Доступна версия ' + label(available) : error ? 'Проверка не завершена' :
        checked ? 'У вас последняя версия' : 'Обновления ещё не проверялись'}</strong>
      {progress ? <progress aria-label="Установка обновления" max={100}
        value={progress.stage === 'download' && progress.percent ? progress.percent : undefined} /> :
        checked && !checking && <small>Последняя проверка · {checked.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</small>}
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    {available && !checking && !progress && <>
      <p>Pult проверит подпись, создаст резервную копию данных и перезапустится после установки.</p>
      {blocked && <p className="warning">{blocked}</p>}
      <button className="primary" disabled={!!blocked} onClick={() => void install()}><ArrowDownToLine />Установить</button>
    </>}
  </section>
}
