import type { Plan } from './queue'

export function agentStats(plan:Plan){
  const groups=new Map<string,{name:string,attempts:number,done:number,failed:number,ms:number,tokens:number,unknown:number,cloud:boolean}>()
  for(const a of plan.tasks.flatMap(t=>t.attempts??[])){
    const cloud=a.model.provider==='codex'
    const name=(cloud?'Codex':'Ollama')+' · '+a.model.name
    const row=groups.get(name)??{name,attempts:0,done:0,failed:0,ms:0,tokens:0,unknown:0,cloud}
    row.attempts++
    if(a.state==='done')row.done++
    if(a.state==='failed')row.failed++
    if(a.ended!==undefined)row.ms+=Math.max(0,a.ended-a.started)
    if(cloud){
      if(a.tokens===undefined)row.unknown++
      else row.tokens+=a.tokens
    }
    groups.set(name,row)
  }
  return Array.from(groups.values())
}

export function AgentStats({plan}:{plan:Plan}){
  const rows=agentStats(plan)
  if(!rows.length)return null
  return <details className="plan-agent-totals">
    <summary>Сводка по исполнителям</summary>
    <table><thead><tr><th>Модель</th><th>Попытки</th><th>Успехи</th><th>Ошибки</th><th>Секунды</th><th>Токены</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.name}>
        <td>{row.name}</td><td>{row.attempts}</td><td>{row.done}</td><td>{row.failed}</td>
        <td>{(row.ms/1000).toFixed(1)}</td><td>{row.cloud ? row.unknown===row.attempts ? 'Нет данных' : row.tokens.toLocaleString()+(row.unknown?' + ?':'') : '—'}</td>
      </tr>)}</tbody>
    </table>
    <small>До 20 последних попыток на шаг. Время завершённых попыток суммируется, в том числе при параллельной работе. «+ ?» означает неполные данные о токенах. Отмены и прерывания входят только в число попыток.</small>
  </details>
}
