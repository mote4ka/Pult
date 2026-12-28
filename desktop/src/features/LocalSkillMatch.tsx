import { useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { ChevronRight, Github, LoaderCircle } from 'lucide-react'
import { tr } from '../i18n'
import { describe } from '../ipc/workspace'
import type { Labels, Skill } from './skillGroups'

type Index = { repo: string, entries: [string, string][] }
type Match = { skill: Skill, exact: boolean }

export function LocalSkillMatch({ skills, labels, apply }: {
  skills: Skill[], labels: Labels, apply: (name: string, paths: Set<string>) => boolean,
}) {
  const [repo, setRepo] = useState('')
  const [busy, checking] = useState(false)
  const [error, fail] = useState('')
  const [results, setResults] = useState<Match[]>()
  const [selected, select] = useState(new Set<string>())
  const [notice, report] = useState('')

  async function compare() {
    if (busy || !repo.trim()) return
    checking(true)
    fail('')
    setResults(undefined)
    report('')
    try {
      const index = await invoke<Index>('skill_repo_index', {repo:repo.trim()})
      const names = new Set(index.entries.map(([name]) => name))
      const hashes = new Set(index.entries.map(([name, hash]) => name + ':' + hash))
      const matches = skills.filter(s => names.has(s.name)).map(skill => ({
        skill, exact: hashes.has(skill.name + ':' + skill.hash),
      })).sort((a,b) => a.skill.name.localeCompare(b.skill.name))
      setRepo(index.repo)
      setResults(matches)
      select(new Set(matches.filter(({skill, exact}) => exact && !labels.has(skill.path)
        && (!skill.origin || skill.origin === index.repo)).map(m => m.skill.path)))
    } catch (e) { fail(describe(e)) }
    finally { checking(false) }
  }
  return <details className="skill-match">
    <summary><ChevronRight className="skill-arrow" /><Github />{tr('Match with a GitHub repository')}</summary>
    <p>{tr('Enter the original repository. Pult compares SKILL.md files locally. Only the repository address goes to GitHub.')}</p>
    <div className="skill-bar">
      <input type="text" maxLength={180} placeholder="owner/repo" aria-label={tr('Repository address')} value={repo}
        disabled={busy} onChange={e => { setRepo(e.target.value); setResults(undefined); fail(''); report('') }}
        onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void compare() } }} />
      <button type="button" disabled={busy || !repo.trim()} onClick={() => void compare()}>
        {busy && <LoaderCircle className="skill-spinner" />}{tr('Compare')}</button>
    </div>
    {error && <p className="warning" role="alert">{error}</p>}
    {results && (!results.length ? <p role="status">{tr('No matching skill names.')}</p> : <>
      <p>{tr('Review the selection. Name-only matches and existing manual groups are unchecked.')}</p>
      <div className="skill-comparison">
        {results.map(({ skill, exact }) => <label key={skill.path}>
          <input type="checkbox" checked={selected.has(skill.path)} onChange={e => {
            const next = new Set(selected)
            if (e.target.checked) next.add(skill.path)
            else next.delete(skill.path)
            select(next)
          }} />
          <span><strong>{'$' + skill.name}</strong> · {exact ? tr('Same SKILL.md') : tr('Name only')}
            <small>{skill.path}</small>
            {skill.origin && skill.origin !== repo && <small>{tr('Repository')} · {skill.origin}</small>}
            {labels.has(skill.path) && <small>{tr('Group name')} · {labels.get(skill.path)}</small>}
          </span>
        </label>)}
      </div>
      <div className="skill-bar">
        <button type="button" className="plain" onClick={() => select(new Set(results.map(m => m.skill.path)))}>
          {tr('Select all')}</button>
        <button type="button" disabled={!selected.size} onClick={() => {
          if (apply(repo, selected)) {
            report(tr('Grouped skills ({0})', selected.size))
            setResults(undefined)
          }
        }}>{tr('Group ({0})', selected.size)}</button>
      </div>
    </>)}
    {notice && <small role="status">{notice}</small>}
  </details>
}
