import { Leaf } from 'lucide-react'
import { toggleEconomy, useEconomy } from './client'
import './economy.css'

export function Economy({disabled=false}: {disabled?:boolean}) {
  const enabled = useEconomy()
  return <button className="plain ollama-eco" type="button" aria-pressed={enabled} disabled={disabled}
    onClick={toggleEconomy} title="2 потока CPU, 4096 токенов контекста, до 512 токенов ответа. После ответа модель выгружается из памяти.">
    <Leaf />{enabled ? 'Экономия' : 'Обычный режим'}
  </button>
}
