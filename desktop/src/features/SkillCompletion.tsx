import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { tr } from '../i18n'
import { describe } from '../ipc/workspace'
import { loadSkills } from './Skills'
import type { Skill } from './skillGroups'

const valid = /^[\p{L}\p{N}_.-]+$/u

export function skillToken(text: string, caret: number) {
  const match = /(?:^|\s)([/$][\p{L}\p{N}_.-]*)$/u.exec(text.slice(0, caret))
  if (!match || (caret < text.length && !/\s/.test(text[caret]!))) return
  return { from: caret - match[1]!.length, to: caret, query: match[1]!.slice(1).toLowerCase() }
}

// The CLI resolves only a leading list of $names. Complete in place in
// that list, or move the selected skill to the front of an existing task.
export function insertSkill(text: string, token: NonNullable<ReturnType<typeof skillToken>>, name: string) {
  const before = text.slice(0,token.from), after = text.slice(token.to)
  const tag = '$' + name
  const leading = before.trim().split(/\s+/).every(w => !w || (w.startsWith('$') && valid.test(w.slice(1))))
  const head = leading ? before + tag + (after ? '' : ' ') : tag + ' ' + before
  const tail = leading ? after : after.replace(/^ /,'')
  return { value: head + tail, caret: head.length + Number(leading && !!after) }
}

export function useSkillCompletion(input: RefObject<HTMLTextAreaElement | null>, profile: string | undefined,
  scope: string, text: string, update: (next: string) => void) {
  const id = useId()
  const [cursor, setCursor] = useState<{scope: string, value: string, caret: number}>()
  const dismissed = useRef<{scope: string, value: string, caret: number} | null>(null)
  const [index, highlight] = useState(0)
  const [result, setResult] = useState<{scope: string, items: Skill[], error?: string}>()
  const restore = useRef<{value: string, caret: number} | undefined>(undefined)
  const token = useMemo(() => profile && cursor?.scope === scope && cursor.value === text
    ? skillToken(text, cursor.caret) : undefined, [profile, cursor, scope, text])
  const open = !!token
  useEffect(() => {
    if (!profile || !open) { setResult(undefined); return }
    let current = true
    void loadSkills(profile).then(({skills}) => {
      if (!current) return
      const enabled = skills.filter(s => s.enabled && valid.test(s.name))
      const names = new Map<string, number>()
      for (const {name} of enabled) names.set(name, (names.get(name) ?? 0) + 1)
      setResult({scope, items:enabled.filter(s => names.get(s.name) === 1)})
    }).catch(error => { if (current) setResult({scope, items:[], error:describe(error)}) })
    return () => { current = false }
  }, [open, profile, scope])
  const data = result?.scope === scope ? result : undefined
  const options = useMemo(() => {
    if (!token || !data) return []
    const selected = new Set<string>()
    for (const word of (text.slice(0,token.from) + text.slice(token.to)).trimStart().split(/\s+/)) {
      if (!word.startsWith('$') || !valid.test(word.slice(1))) break
      selected.add(word.slice(1))
    }
    const q = token.query
    const rank = (s: Skill) => Number(!s.name.toLowerCase().startsWith(q))
    return data.items.filter(s => !selected.has(s.name) && s.name.toLowerCase().includes(q))
      .sort((a,b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0,50)
  }, [token, data, text])
  const active = options[index] ? index : 0
  useLayoutEffect(() => {
    if (open && options.length) document.getElementById(id + active)?.scrollIntoView?.({block:'nearest'})
  }, [id, open, options, active])
  useLayoutEffect(() => {
    const next = restore.current
    restore.current = undefined
    if (next && next.value === text) input.current?.setSelectionRange(next.caret,next.caret)
  }, [input, text, cursor])
  function inspect(el: HTMLTextAreaElement, selection = false) {
    const caret = el.selectionStart
    const previous = dismissed.current
    if (selection && previous?.scope === scope && previous.value === el.value && previous.caret === caret) return
    dismissed.current = null
    if (selection && cursor?.scope === scope && cursor.value === el.value && cursor.caret === caret && el.selectionEnd === caret) return
    if (el.selectionEnd !== caret || !skillToken(el.value, caret)) {
      if (cursor) setCursor(undefined)
      return
    }
    setCursor({ scope, value:el.value, caret })
    highlight(0)
  }
  function choose(skill: Skill) {
    if (!token || input.current?.value !== text) return
    const next = insertSkill(text, token, skill.name)
    if (next.value.length > 32000) return
    setCursor(undefined)
    input.current.focus()
    restore.current = next
    update(next.value)
  }
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false
    if (e.key === 'Escape') {
      dismissed.current = cursor ?? null
      setCursor(undefined)
    }
    else if (!data && e.key === 'Enter') {
      // Do not send a partial name while the profile catalog is loading.
      e.preventDefault()
      return true
    } else if (!options.length) return false
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      highlight((active + options.length + (e.key === 'ArrowDown' ? 1 : -1)) % options.length)
    } else if (e.key === 'Enter' || e.key === 'Tab') choose(options[active]!)
    else return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  const tooLong = token && options[active] && insertSkill(text,token,options[active].name).value.length > 32000
  return { inspect, keyDown, props: {
    onBlur: () => setCursor(undefined),
    onSelect: (e: React.SyntheticEvent<HTMLTextAreaElement>) => inspect(e.currentTarget, true),
    'aria-controls': open ? id : undefined,
    'aria-autocomplete': 'list' as const,
    'aria-activedescendant': open && options.length ? id + active : undefined,
  }, list: open && <div className="popup skill-suggestions" role="listbox" id={id} aria-label={tr('Choose a skill')}
    onMouseDown={e => e.preventDefault()}>
    {options.map((s, i) => <div key={s.name} id={id+i} role="option" aria-selected={i===active}
      className="skill-choice" aria-label={'$'+s.name} onClick={() => choose(s)}>
      <strong className="truncate">{'$'+s.name}</strong>
      <small className="truncate">{s.description}</small>
    </div>)}
    {tooLong && <small role="alert">{tr('Shorten the message before adding a skill.')}</small>}
    {!options.length && <small role="status">{!data ? tr('Loading skills…') : data.error ||
      (data.items.length ? tr('No results') : tr('No enabled skills. Check Settings → Skills.'))}</small>}
  </div> }
}
