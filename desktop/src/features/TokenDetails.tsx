import type { Turn } from '../ipc/workspace'
import { locale, tr } from '../i18n'
import type { Totals } from './report'
import './token-details.css'

function amount(value: number | null | undefined) {
  return value == null ? '—' : value.toLocaleString(locale)
}

export function TokenDetails({ row }: { row: Totals }) {
  const assistant = row.helperMeasured ? row.helperTokens : undefined
  const main = row.measured && (!row.helperMeasured || assistant != null) ? row.tokens - (assistant ?? 0) - (row.workerTokens ?? 0) : undefined
  const detail = row.breakdown
  const sum = detail ? detail.input + detail.output : 0
  return <div className="token-details">
    <div className="token-sources">
      {!!row.requests && <span>{tr('Main chat')} <b>{amount(main)}{row.measured > 0 && (row.partialLeader || row.measured < row.requests) && '*'}</b></span>}
      {!!row.workerCalls && <span>{tr('Team workers')} <b>{amount(row.workerMeasured ? row.workerTokens : undefined)}{(row.workerMeasured ?? 0) < row.workerCalls ? '*' : ''}</b></span>}
      {!!row.helperCalls && <span>{tr('Assistant')} <b>{amount(assistant)}{row.helperMeasured && row.helperMeasured < row.helperCalls ? '*' : ''}</b></span>}
    </div>
    {row.partialLeader && <small>{tr('The leader reported usage for only part of the task.')}</small>}
    {!!row.detailed && detail && <>
      <small>{tr('Main chat breakdown · {0} of {1} requests · {2} model calls',row.detailed,row.requests,amount(detail.calls))}</small>
      {sum > 0 && <div className="token-bar" aria-hidden="true">
        <i style={{width: 100 * (detail.input - detail.cached) / sum + '%'}} />
        <i style={{width: 100 * detail.cached / sum + '%'}} />
        <i style={{width: 100 * detail.output / sum + '%'}} />
      </div>}
      <div className="token-key">
        <span>{tr('Uncached input')} <b>{amount(detail.input - detail.cached)}</b></span>
        <span>{tr('Cached input')} <b>{amount(detail.cached)}</b></span>
        <span>{tr('Output tokens')} <b>{amount(detail.output)}</b></span>
      </div>
      <small>{tr('Input total {0} · Reasoning included in output {1}',amount(detail.input),amount(detail.reasoning))}</small>
    </>}
    <small>{tr('Recorded tokens do not measure subscription quota. Separate Codex subagent counts are unavailable.')}</small>
  </div>
}

export function TurnDetails({ turn }: { turn: Turn }) {
  const helper = turn.timeline?.helperUsage
  const detail = turn.timeline?.breakdown
  const workers = turn.timeline?.teamUsage ?? []
  const workerTokens = workers.reduce((n,w)=>n+(w.tokens ?? 0),0)
  if (!helper && !detail && !workers.length) return null
  return <details className="turn-usage">
    <summary>{tr('Token details')}</summary>
    <TokenDetails row={{requests:1, measured:turn.tokens == null ? 0 : 1, elapsed:turn.elapsed ?? 0,
      timed:turn.elapsed == null ? 0 : 1, tokens:(turn.tokens ?? 0) + (helper?.tokens ?? 0) + workerTokens,
      partialLeader:turn.timeline?.partialLeader, workerCalls:workers.length, workerMeasured:workers.filter(w=>w.tokens!=null).length, workerTokens,
      helperCalls:helper?.calls, helperMeasured:helper?.measured, helperTokens:helper?.tokens,
      detailed:detail ? 1 : 0, breakdown:detail }} />
    {helper && <small>{helper.model} · {tr('Usage recorded for {0} of {1} assistant calls.',helper.measured,helper.calls)}</small>}
  </details>
}
