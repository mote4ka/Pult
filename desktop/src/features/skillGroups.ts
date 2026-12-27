export type Skill = { name: string, description: string, path: string, scope: string, enabled: boolean }
export type Item = { name: string, description: string, commit?: string }
export type Pack = { repo: string, revision: string, skills: Item[] }
export type Row = Item & { native?: Skill }
export type Group = {
  id: string, label: string, repo?: string, pack?: Pack, rows: Row[], total: number, manual?: boolean,
}
export type Labels = Map<string, string>

export function readLabels(profile: string): Labels {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem('pult.skillGroups.' + profile) ?? '[]')
    if (Array.isArray(entries)) return new Map(entries.filter(pair => Array.isArray(pair)
      && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[1].length <= 80))
  } catch { /* Missing or malformed local settings leave the original list intact. */ }
  return new Map()
}

function repository(repo: string) {
  return { id: 'github:' + repo.toLowerCase(), label: repo.split('/')[1]!, repo }
}

export function isBuiltIn(skill: Skill) {
  return skill.scope === 'system' || /[\\/]skills[\\/]\.system[\\/]/i.test(skill.path)
}

function source(s: Skill, labels: Labels) {
  if (isBuiltIn(s)) return { id: '', label: '' }
  const path = s.path.replaceAll('\\', '/')
  const shared = path.match(/\/\.agents\/skills\/pult\/([\w-]+)\+([\w.-]+)\/[^/]+\/SKILL\.md$/i)
  if (shared) return repository(shared[1] + '/' + shared[2])
  const manual = labels.get(s.path)
  const nested = path.match(/\/skills\/([^/.][^/]*)\/(?:[^/]+\/)+SKILL\.md$/i)
  const folder = manual ?? nested?.[1]
    ?? path.match(/\/skills\/(noslop|humanizer)\/SKILL\.md$/i)?.[1]
    ?? s.name.match(/^(noslop|humanizer)(?:[-_.]|$)/i)?.[1]?.toLowerCase()
  if (folder) return { id: 'local:' + folder.toLowerCase(), label: folder, manual: !!manual }
  return { id: '', label: '' }
}

// The manifest owns shared installations. Codex supplies the per-profile state
// only for the matching repository and skill, never just a matching name.
export function groups(skills: Skill[], labels: Labels, query: string, picker: boolean,
  scope: (value: string) => string, packs: Pack[] = []) {
  const rows = new Map<string, Group>()
  const shared = new Map<string, Map<string, Row>>()
  for (const pack of packs) {
    const group = repository(pack.repo)
    const items = pack.skills.map(s => ({ ...s }))
    rows.set(group.id, { ...group, pack, rows: items, total: 0 })
    shared.set(group.id, new Map(items.map(item => [item.name.toLowerCase(), item])))
  }
  for (const skill of skills) {
    const origin = source(skill, labels)
    const group: Group = rows.get(origin.id) ?? { ...origin, rows: [], total: 0 }
    const match = shared.get(origin.id)?.get(skill.name.toLowerCase())
    if (match && !match.native) match.native = skill
    else group.rows.push({ name: skill.name, description: skill.description, native: skill })
    rows.set(group.id, group)
  }
  // Compute membership before filtering. Searching for one member of a
  // package must not move that result to the standalone section.
  for (const [id, group] of rows) {
    group.total = group.rows.length
    group.rows = group.rows.filter(({name, description, native}) =>
      (!picker || native?.enabled) &&
      (!query || [group.label, group.repo ?? '', name, description, native ? scope(native.scope) : '', picker ? '' : native?.path ?? '']
        .some(value => value.toLowerCase().includes(query))))
      .sort((a, b) => a.name.localeCompare(b.name))
    if (!group.rows.length) rows.delete(id)
  }
  return [...rows.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || a.label.localeCompare(b.label))
}

export function isPackage(group: Group) {
  return !!group.id && (group.total > 1 || !!group.manual)
}
