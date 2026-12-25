import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Chat } from '../src/chat.mjs'

test('upgrade a copy of the stage 0 database twice, preserving history and pool settings',t=>{
  const dir=mkdtempSync(join(tmpdir(),'pult-upgrade-'))
  t.after(()=>rmSync(dir,{recursive:true}))
  const original=new DatabaseSync(join(dir,'source.sqlite'))
  const copy=join(dir,'copy.sqlite')
  try {
    original.exec(readFileSync(new URL('./fixtures/prototype.sql',import.meta.url),'utf8'))
    original.prepare('VACUUM INTO ?').run(copy)
    for (let i=0;i<2;i++) {
      const chat=new Chat(copy)
      try {
        const {project,profiles,turns}=chat.state()
        assert.equal(project.note,'Проверить сборку')
        assert.equal(profiles.length,5)
        assert.equal(profiles.find(p=>p.name==='Рабочий').enabled,0)
        assert.equal(profiles.find(p=>p.id==='ollama-fast').enabled,i)
        assert.equal(profiles.find(p=>p.id==='ollama-coding').enabled,0)
        assert.deepEqual(turns.map(t=>t.state),['done','stopped','stopped'])
        assert.equal(turns[1].context,'Фрагмент')
        assert.equal(turns[2].answer,'Текст')
        assert.equal(chat.binding('first','codex','test-a'),undefined)
        assert.equal(chat.state('forma').turns[0].state,'failed')
        assert.deepEqual(chat.query('PRAGMA foreign_key_check').all(),[])
        chat.toggle('ollama-fast',true)
      } finally { chat.db.close() }
    }
    assert.equal(original.prepare('SELECT count(*) AS n FROM profiles').get().n,3)
    assert.equal(original.prepare('SELECT state FROM turns WHERE id=4').get().state,'pending')
  } finally { original.close() }
})
