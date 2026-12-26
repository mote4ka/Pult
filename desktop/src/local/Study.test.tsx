import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Study, studyCards } from './Study'
import { agentStats } from './AgentStats'
import { task } from './queue'
import { studyPages } from '../state/attachments'

afterEach(()=>{cleanup();vi.unstubAllGlobals()})

it('preserves physical page numbers and uses only phrases from each page',()=>{
  const pages=['Первая страница описывает вращение Земли.','  ','Третья страница описывает её орбиту.']
  const cards=studyCards(pages)
  expect(cards.map(c=>c.page)).toEqual([1,3])
  for(const card of cards)expect(card.question.replace('［…］',card.answer)).toBe(pages[card.page-1])
})

it('groups stored attempts by provider and model and separates missing counts',()=>{
  const cloud={provider:'codex' as const,name:'one',identity:'private',profile:'a',version:'1',effort:null}
  const local={name:'one',digest:'1'}
  const t=task('A','x','y',local)
  const base={operation:'op',revision:0,started:0,ended:100,model:cloud}
  t.attempts=[{...base,number:1,state:'failed'},{...base,number:2,state:'done',tokens:23},{...base,model:local,number:3,state:'done'}]
  const rows=agentStats({goal:'',memory:'',tasks:[t]})
  expect(rows).toMatchObject([{attempts:2,done:1,failed:1,tokens:23,unknown:1,ms:200},{attempts:1,ms:100,cloud:false}])
  expect(JSON.stringify(rows)).not.toContain('private')
})

// Minimal three-page PDF with a blank middle page and an embedded text stream.
function sample(){
  let body='%PDF-1.4\n'
  const offsets=[0]
  function obj(data:string){
    offsets.push(body.length)
    body+=(offsets.length-1)+' 0 obj\n'+data+'\nendobj\n'
  }
  obj('<< /Type /Catalog /Pages 2 0 R >>')
  obj('<< /Type /Pages /Count 3 /Kids [4 0 R 6 0 R 8 0 R] >>')
  obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const pages=['Photosynthesis converts sunlight into energy.','','Evaporation changes liquid into a gas.']
  for(const [i,text] of pages.entries()){
    obj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 550 600] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(5+i*2)+' 0 R >>')
    const stream='BT /F1 14 Tf 50 500 Td ('+text+') Tj ET'
    obj('<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream')
  }
  const pos=body.length
  body+='xref\n0 10\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')
  body+='trailer\n<< /Size 10 /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF'
  return new File([body],'study.pdf',{type:'application/pdf'})
}

it('opens a real PDF, links notes to source text and flips a card',async()=>{
  const worker='pdfjs-dist/legacy/build/pdf.worker.mjs'
  vi.stubGlobal('pdfjsWorker',await import(worker))
  const pages=await studyPages(sample())
  expect(pages).toHaveLength(3)
  expect(pages[2]).toContain('Evaporation')
  render(<Study/>)
  fireEvent.click(screen.getByText('Учёба по PDF · конспект и карточки'))
  fireEvent.change(screen.getByLabelText('Выбрать PDF'),{target:{files:[sample()]}})
  fireEvent.click(await screen.findByText('Стр. 3'))
  expect(document.querySelector('.study-page')?.textContent).toContain('Evaporation')
  fireEvent.click(screen.getByText('Карточки'))
  fireEvent.click(screen.getByText('Следующая'))
  fireEvent.click(screen.getByText('Показать ответ'))
  expect(screen.getByText('Evaporation')).toBeDefined()
},12000)
