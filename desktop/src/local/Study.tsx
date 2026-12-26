import { useState } from 'react'
import { studyPages } from '../state/attachments'

type Card={page:number,quote:string,question:string,answer:string}

// Keep one extractive note per physical page. A cloze card reveals only
// text that is present verbatim on that page, with whitespace normalized.
export function studyCards(pages:string[]):Card[]{
  return pages.flatMap((source,index)=>{
    const text=source.replace(/\s+/gu,' ').trim()
    const sentences=text.match(/[^.!?。！？]+[.!?。！？]*/gu)??[]
    const quote=(sentences.find(s=>s.trim().length>=32 && s.length<=420)??text.slice(0,420)).trim()
    if(!quote)return []
    const words=Array.from(quote.matchAll(/[\p{L}\p{M}]{4,}/gu))
    const word=words.find(w=>w[0].length>=7)??words[0]??quote.match(/[\p{L}\p{N}]+/u)
    if(!word)return []
    const pos=word.index??0
    const answer=word[0]
    return [{page:index+1,quote,answer,question:quote.slice(0,pos)+'［…］'+quote.slice(pos+answer.length)}]
  })
}

export function Study(){
  const [book,load]=useState<{name:string,pages:string[],cards:Card[]}>()
  const [error,warn]=useState('')
  const [busy,lock]=useState(false)
  const [source,open]=useState(0)
  const [testing,mode]=useState(false)
  const [index,select]=useState(0)
  const [visible,reveal]=useState(false)
  const [copied,report]=useState('')
  function move(i:number){
    select(i)
    open(0)
    reveal(false)
  }
  async function read(file:File){
    lock(true)
    load(undefined)
    move(0)
    warn('')
    report('')
    mode(false)
    try{
      const pages=await studyPages(file)
      const cards=studyCards(pages)
      if(!cards.length)throw Error()
      load({name:file.name,pages,cards})
    }catch{warn('Не удалось прочитать PDF. Выберите текстовый документ без пароля до 16 МиБ, 100 страниц и 100 000 символов.')}
    finally{lock(false)}
  }
  const card=book?.cards[index]
  const link=(n:number)=><button className="plain" aria-expanded={source===n} onClick={()=>open(source===n?0:n)}>Стр. {n}</button>
  const page=(n:number)=>source===n && <div className="local-text study-page" tabIndex={0}>{book?.pages[n-1]}</div>
  return <details className="local-card study">
    <summary>Учёба по PDF · конспект и карточки</summary>
    <small>Текст извлекается на устройстве. Документ не передаётся моделям. Для каждой страницы с текстом выбирается цитата. Сканам нужно распознавание текста.</small>
    <label>Выбрать PDF<input type="file" accept=".pdf,application/pdf" disabled={busy} onChange={e=>{
      const file=e.target.files?.[0]
      e.target.value=''
      if(file)void read(file)
    }}/></label>
    {busy && <small role="status">Читаем документ…</small>}
    {error && <small role="alert" className="warning">{error}</small>}
    {book && card && <>
      <strong>{book.name} · страниц {book.pages.length} · карточек {book.cards.length}</strong>
      <div className="local-row">
        <button aria-pressed={!testing} onClick={()=>{mode(false);move(0)}}>Конспект</button>
        <button aria-pressed={testing} onClick={()=>{mode(true);move(0)}}>Карточки</button>
        <button className="plain" onClick={()=>load(undefined)}>Закрыть PDF</button>
      </div>
      {testing ? <>
        <div className="local-row"><small>{index+1} / {book.cards.length}</small>{link(card.page)}</div>
        <p>{card.question}</p>
        <div className="local-row">
          {visible?<strong>{card.answer}</strong>:<button onClick={()=>reveal(true)}>Показать ответ</button>}
          <button disabled={!index} onClick={()=>move(index-1)}>Предыдущая</button>
          <button disabled={index+1>=book.cards.length} onClick={()=>move(index+1)}>Следующая</button>
        </div>
        {page(card.page)}
      </> : <>
        <div className="study-notes">{book.cards.map(c=><div key={c.page}>
          {link(c.page)}<p>{c.quote}</p>{page(c.page)}
        </div>)}</div>
        <button onClick={async()=>{
          try{
            await navigator.clipboard.writeText([book.name,...book.cards.map(c=>'[стр. '+c.page+'] '+c.quote)].join('\n\n'))
            report('Конспект скопирован.')
          }catch{report('Скопируйте текст вручную.')}
        }}>Скопировать конспект</button>
        {copied && <small role="status">{copied}</small>}
      </>}
    </>}
  </details>
}
