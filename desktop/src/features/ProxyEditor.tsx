import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { Activity, ArrowLeftRight, Globe, MapPin } from 'lucide-react'
import { tr } from '../i18n'
import { describe, type ProxyInfo, type ProxySettings } from '../ipc/workspace'
import { parseProxyLine, type ProxyImport } from './proxyImport'

type Location = { pingMs: number | null, ip?: string, city?: string, region?: string, country?: string }
type Login = { username: string, password: string }
type Draft = ReturnType<typeof proxyDraft>
export function proxyDraft(info?: ProxyInfo) {
  const [protocol, address] = info?.endpoint.split('://') ?? []
  return {
    enabled: info?.enabled ?? false, protocol: protocol ?? 'https', address: address ?? '',
    login: !!info?.hasLogin, replace: false, username: '', password: '',
  }
}

export function proxySettings(draft: Draft, saved?: ProxyInfo): ProxySettings | null {
  if (!draft.enabled) return saved ? {
    enabled: false, endpoint: saved.endpoint, auth: {kind: saved.hasLogin ? 'keep' : 'none'},
  } : null
  const endpoint = draft.protocol + '://' + draft.address.trim()
  const keep = !draft.replace && saved?.hasLogin && endpoint === saved.endpoint
  return {
    endpoint, enabled: draft.enabled,
    auth: !draft.login ? { kind: 'none' } : keep ? { kind: 'keep' }
      : { kind: 'replace', username: draft.username, password: draft.password },
  }
}

function LoginFields({ profile, endpoint, draft, update }: {
  profile?: string, endpoint?: string, draft: Draft, update: (next: Partial<Draft>) => void,
}) {
  const [stored, show] = useState<Login>()
  const [error, fail] = useState('')
  useEffect(() => {
    show(undefined)
    fail('')
    if (!profile || !endpoint) return
    let current = true
    async function read() {
      try {
        const pair = await invoke<Login>('proxy_login', { profile, endpoint })
        if (current) show(pair)
      } catch (e) { if (current) fail(describe(e)) }
    }
    void read()
    return () => { current = false }
  }, [profile, endpoint])

  // Leave the stored pair out of the parent draft until the user edits it.
  const loading = !!endpoint && !stored && !error
  const {username, password} = endpoint && stored ? stored : draft
  function edit(username: string, password: string) {
    update({username, password, replace:true})
  }
  return <>
    <div className="proxy-credentials">
      <label>{tr('Proxy username')}<input type="text" value={username} required disabled={loading}
        autoComplete="off" spellCheck={false} maxLength={255} onChange={e => edit(e.target.value, password)} /></label>
      <button type="button" className="icon" title={tr('Swap username and password')} aria-label={tr('Swap username and password')}
        disabled={loading || !password} onClick={() => edit(password, username)}><ArrowLeftRight /></button>
      <label>{tr('Proxy password')}<input type="text" value={password} autoComplete="off" spellCheck={false}
        maxLength={255} disabled={loading} onChange={e => edit(username, e.target.value)} /></label>
    </div>
    {error ? <p className="warning" role="alert">{error}</p> :
      <small>{endpoint ? tr('Credentials saved on this device') :
        tr('Windows protects the saved login and password. Only use trusted proxies.')}</small>}
  </>
}

export function ProxyEditor({ profile, saved, draft, change }: {
  profile?: string, saved?: ProxyInfo, draft: Draft, change: (value: Draft) => void,
}) {
  const [service, select] = useState('ipWho')
  const [line, editLine] = useState('')
  const [choices, setChoices] = useState<ProxyImport[]>([])
  const [imported, setImported] = useState(false)
  const [result, report] = useState<Location>()
  const [error, fail] = useState('')
  const [pending, busy] = useState(false)
  const settings = proxySettings(draft, saved)
  const windows = /Win/i.test(navigator.platform)
  function clear() { report(undefined); fail('') }
  function update(partial: Partial<Draft>) {
    clear()
    setImported(false)
    change({ ...draft, ...partial })
  }
  function address(value: string) {
    const url = /^(https?|socks5h?):\/\/(.+?)\/?$/i.exec(value.trim())
    const address = url ? url[2]! : value
    update({
      protocol: url ? url[1]!.toLowerCase() : draft.protocol,
      address, ...(address.trim() !== draft.address.trim() && {username:'', password:'', replace:false}),
    })
  }
  function apply(item: ProxyImport) {
    if (item.username && !windows) {
      fail(tr('Saving proxy passwords is only available on Windows.'))
      return
    }
    const {protocol, address, username, password} = item
    update({protocol, address, username, password, login:!!username, replace:true})
    editLine('')
    setChoices([])
    setImported(true)
  }
  function input(value: string) {
    clear()
    setImported(false)
    setChoices([])
    editLine(value)
  }
  function parse(value: string) {
    const raw = value.trim()
    input(raw)
    const options = parseProxyLine(raw, draft.protocol)
    if (!options.length) fail(tr('Could not parse this line. Check the host, port and order of fields.'))
    else if (options.length === 1) apply(options[0]!)
    else setChoices(options)
  }
  async function check() {
    if (!settings || pending || line.trim()) return
    clear()
    busy(true)
    try {
      report(await invoke<Location>('test_proxy', { profile: profile ?? null, settings, service }))
    } catch (e) { fail(describe(e)) }
    finally { busy(false) }
  }
  return <fieldset className="proxy-editor" disabled={pending}>
    <label className="check"><input type="checkbox" checked={draft.enabled}
      onChange={e => { input(''); update({enabled:e.target.checked}) }} />{tr('Use a proxy for this profile')}</label>
    {draft.enabled && <>
      <div className="proxy-import">
        <div className="proxy-fields">
          <label>{tr('Quick import')}<input type="text" placeholder="ip:port:user:pass" value={line}
            autoComplete="off" spellCheck={false} maxLength={4096}
            ref={node => node?.setCustomValidity(line.trim() ? tr('Import the line or clear it before saving.') : '')}
            onChange={e => input(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); parse(line) }
            }}
            onPaste={e => { e.preventDefault(); parse(e.clipboardData.getData('text/plain')) }} /></label>
          <button type="button" disabled={!line.trim()} onClick={() => parse(line)}>{tr('Parse line')}</button>
        </div>
        {choices.length > 0 ? <div className="proxy-choices">
          <small>{tr('Choose the order of the fields')}</small>
          {choices.map(option => <button key={option.format} className="plain" type="button"
            onClick={() => apply(option)}><code>{option.format}</code><span>{option.address}</span></button>)}
        </div> : imported ? <small role="status">{tr('Fields filled in. Review them before saving.')}</small> :
          <small>{tr('Paste one line, for example user:pass@host:port. Without a prefix the selected protocol is used.')}</small>}
        {error && line && <p className="warning" role="alert">{error}</p>}
      </div>
      <div className="proxy-fields">
        <label>{tr('Protocol')}<select value={draft.protocol} onChange={e => update({protocol:e.target.value})}>
          <option value="https">HTTPS</option>
          <option value="http">HTTP</option>
          <option value="socks5">SOCKS5</option>
          <option value="socks5h">SOCKS5h</option>
        </select></label>
        <label>{tr('Host and port')}<input type="text" required autoComplete="off" spellCheck={false}
          onPaste={e => {
            const value = e.clipboardData.getData('text/plain').trim()
            if (/[@|;,\s]|:.*:/.test(value)) { e.preventDefault(); parse(value) }
          }}
          placeholder={draft.protocol.startsWith('socks') ? '127.0.0.1:1080' : 'proxy.example:443'}
          maxLength={1024} value={draft.address} onChange={e => address(e.target.value)} /></label>
      </div>
      {(windows || saved?.hasLogin) && <label className="check"><input type="checkbox" checked={draft.login}
        onChange={e => update({login:e.target.checked})} />{tr('Proxy authentication')}</label>}
      {settings && settings.auth.kind !== 'none' && <LoginFields
        profile={profile} endpoint={settings.auth.kind === 'keep' ? settings.endpoint : undefined}
        draft={draft} update={update} />}
      <div className="proxy-test">
        <div className="proxy-fields">
          <label>{tr('IP lookup service')}<select value={service} onChange={e => { clear(); select(e.target.value) }}>
            <option value="ipWho">ipwho.is</option>
            <option value="ipApi">ipapi.co</option>
          </select></label>
          <button type="button" disabled={!!line.trim() || !draft.address.trim() || (settings?.auth.kind === 'replace' && !draft.username)}
            onClick={() => void check()}><Globe />{pending ? tr('Checking…') : tr('Test proxy')}</button>
        </div>
        <small>{tr('The selected service sees the outgoing IP. Location is approximate.')}</small>
        {result && <output className="proxy-result" role="status">
          <span title={tr('TCP connection time to the proxy, excluding DNS and IP lookup')}>
            <Activity />{result.pingMs == null ? tr('Ping unavailable') :
              tr('Ping · {0} ms', result.pingMs === 0 ? '<1' : result.pingMs)}
          </span>
          {result.ip ? <>
            <strong>{result.ip}</strong>
            <span><MapPin />{[...new Set([result.city, result.region, result.country].filter(Boolean))].join(', ') || tr('Location unavailable')}</span>
          </> : <span className="warning">{tr('The proxy port responded, but IP lookup failed. Check authentication or try another service.')}</span>}
        </output>}
        {error && !line && <p className="warning" role="alert">{error}</p>}
      </div>
      <small>{tr('Codex uses this proxy without system fallback. Pult opens a temporary local port for SOCKS5.')}</small>
      <small>{tr('Applies to new Codex CLI processes for this profile. Browser sign-in and project commands use their own network settings.')}</small>
    </>}
  </fieldset>
}
