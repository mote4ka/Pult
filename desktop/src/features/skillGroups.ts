export type Skill = {
  name: string, description: string, path: string, scope: string, enabled: boolean,
  origin?: string | null, hash?: string, sharedCopy?: boolean,
}
export type Item = { name: string, description: string, commit?: string, hash?: string }
export type Pack = { repo: string, revision: string, description?: string, skills: Item[] }
export type Row = Item & { native?: Skill }
export type Group = {
  id: string, label: string, repo?: string, pack?: Pack, rows: Row[], total: number, manual?: boolean,
  basis?: 'repository' | 'folder' | 'prefix',
}
export type Labels = Map<string, string>

export function labelKey(profile: string) {
  return profile ? 'pult.skillGroups.' + profile : 'pult.localSkillGroups'
}

export function readLabels(profile: string): Labels {
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(labelKey(profile)) ?? '[]')
    if (Array.isArray(entries)) return new Map(entries.filter(pair => Array.isArray(pair)
      && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[1].length <= 140))
  } catch { /* Missing or malformed local settings leave the original list intact. */ }
  return new Map()
}

// A local label can organize an existing CLI row, never create one. Preserve
// account overrides and keep the two stores independent when editing.
export function profileLabels(skills: Skill[], overrides: Labels, local: Labels) {
  const pathKey = (path: string) => path.replace(/^\\\\\?\\/, '').replaceAll('\\', '/')
  const fallback = new Map(Array.from(local, ([path, label]) => [pathKey(path), label] as const))
  const result = new Map(overrides)
  for (const skill of skills) {
    if (skill.scope !== 'user' || overrides.has(skill.path)) continue
    const name = fallback.get(pathKey(skill.path))
    if (name) result.set(skill.path, name)
  }
  return result
}

function repository(repo: string) {
  return { id: 'github:' + repo.toLowerCase(), label: repo.split('/')[1]!, repo }
}

export function isBuiltIn(skill: Skill) {
  return skill.scope === 'system' || /[\\/]skills[\\/]\.system[\\/]/i.test(skill.path)
}

// A shared installation is a separate copy even when the local file is
// byte-for-byte identical. The origin is a display hint, never a pack ID.
export function localInventory(skills: Skill[], packs: Pack[]) {
  const installed = new Map<string, string>()
  for (const pack of packs) for (const s of pack.skills) {
    if (s.hash) installed.set(s.name + ':' + s.hash, pack.repo)
  }
  return skills.map(s => {
    const shared = installed.get(s.name + ':' + s.hash)
    return { ...s, origin: s.origin || shared, sharedCopy: !!shared }
  })
}

function prefix(name: string) {
  return name.toLowerCase().split(/[-_.]/, 1)[0]!
}

function source(s: Skill, labels: Labels, prefixes: Map<string, number>): Omit<Group, 'rows' | 'total'> {
  if (isBuiltIn(s)) return { id: '', label: '' }
  const path = s.path.replaceAll('\\', '/')
  const shared = path.match(/\/\.agents\/skills\/pult\/([\w-]+)\+([\p{L}\p{N}_.-]+)\/[^/]+\/SKILL\.md$/iu)
  if (shared && s.scope !== 'local') return repository(shared[1] + '/' + shared[2])
  const manual = labels.get(s.path)
  // A manual selection on the local tab must not pull in unchecked skills
  // with the same folder name or prefix. Keep legacy profile groups intact.
  const key = (kind: string, value: string) => (s.scope === 'local' ? kind : 'local') + ':' + value.toLowerCase()
  if (manual) return { id: key('manual', manual), label: manual, manual: true }
  if (s.origin) return { id: key('origin', s.origin), label: s.origin, basis: 'repository' }
  const nested = path.match(/\/skills\/([^/.][^/]*)\/(?:[^/]+\/)+SKILL\.md$/i)
  const folder = nested?.[1]
  if (folder) return { id: key('folder', folder), label: folder, basis: 'folder' }
  const stem = prefix(s.name)
  if (['noslop', 'humanizer'].includes(stem) || (stem.length >= 3 && (prefixes.get(stem) ?? 0) >= 3)) {
    return { id: key('prefix', stem), label: stem, basis: 'prefix' }
  }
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
  const prefixes = new Map<string, number>()
  for (const skill of skills) {
    if (skill.scope !== 'local' || skill.origin || labels.has(skill.path)) continue
    const stem = prefix(skill.name)
    prefixes.set(stem, (prefixes.get(stem) ?? 0) + 1)
  }
  for (const skill of skills) {
    const origin = source(skill, labels, prefixes)
    const group: Group = rows.get(origin.id) ?? { ...origin, rows: [], total: 0 }
    if (origin.manual) group.manual = true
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
      (!query || [group.label, group.repo ?? '', group.pack?.description ?? '', name, description, native ? scope(native.scope) : '', picker ? '' : native?.path ?? '']
        .some(value => value.toLowerCase().includes(query))))
      .sort((a, b) => a.name.localeCompare(b.name))
    if (!group.rows.length) rows.delete(id)
  }
  return [...rows.values()].sort((a, b) => Number(!a.id) - Number(!b.id) || a.label.localeCompare(b.label))
}

export function isPackage(group: Group) {
  return !!group.id && (group.total > 1 || !!group.manual || group.basis === 'repository')
}
