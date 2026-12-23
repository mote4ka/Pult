// Parsing stays in the editor. No clipboard access, IPC or network requests.
export type ProxyImport = {
  protocol: string, address: string, username: string, password: string, format: string
}

function hostKind(host: string) {
  if (/^\[[0-9a-f:.]+\]$/i.test(host)) {
    try { return new URL('http://' + host).hostname.startsWith('[') ? 2 : 0 }
    catch { return 0 }
  }
  if (/^[\d.]+$/.test(host)) {
    const parts = host.split('.')
    return parts.length === 4 && parts.every(p => /^(0|[1-9]\d{0,2})$/.test(p) && +p <= 255) ? 2 : 0
  }
  if (host.length > 253 || !host.split('.').every(p => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p))) return 0
  return host.includes('.') || host === 'localhost' ? 2 : 1
}

function port(value: string) {
  return /^\d{1,5}$/.test(value) && +value > 0 && +value <= 65535
}

// Keep bracketed IPv6 addresses intact when separating the fields.
const colon = /:(?![^\[\]]*\])/
const orders = [
  'host:port:user:pass', 'user:pass:host:port',
  'host:user:pass:port', 'port:host:user:pass',
  'user:pass:port:host', 'port:user:pass:host',
  'host:user:port:pass', 'port:user:host:pass',
  'user:host:port:pass', 'user:port:host:pass',
  'user:host:pass:port', 'user:port:pass:host',
]

export function parseProxyLine(line: string, fallback: string): ProxyImport[] {
  const raw = line.trim()
  if (!raw || raw.length > 4096 || /[\r\n]/.test(raw)) return []
  const prefix = /^([a-z][a-z0-9+.-]*):\/\//i.exec(raw)
  const protocol = prefix?.[1]?.toLowerCase() ?? fallback
  if (!['http','https','socks5','socks5h'].includes(protocol)) return []
  const body = raw.slice(prefix?.[0].length ?? 0)
  const options: ProxyImport[] = []
  function add(host: string, number: string, user: string, pass: string, format: string, encoded = false) {
    if (!hostKind(host) || !port(number)) return
    if (encoded) {
      try { user = decodeURIComponent(user); pass = decodeURIComponent(pass) }
      catch { return }
    }
    if ((format.includes('user') && !user) || user.includes(':') || /[\x00-\x1f\x7f]/.test(user + pass)) return
    if ([user,pass].some(s => new TextEncoder().encode(s).length > 255)) return
    options.push({protocol, address: host + ':' + Number(number), username: user, password: pass, format})
  }
  function pair(endpoint: string, auth: string, reversed: boolean) {
    const parts = endpoint.trim().replace(/\/$/, '').split(colon)
    const at = auth.indexOf(':')
    if (parts.length !== 2 || at < 1) return
    add(parts[0]!, parts[1]!, auth.slice(0,at), auth.slice(at+1),
      reversed ? 'host:port@user:pass' : 'user:pass@host:port', !!prefix)
  }

  if (body.includes('@')) {
    const last = body.lastIndexOf('@')
    pair(body.slice(last+1), body.slice(0,last), false)
    const first = body.indexOf('@')
    pair(body.slice(0,first), body.slice(first+1), true)
    if (options.length) return options
  }
  const parts = body.split(colon)
  if (parts.length === 2) {
    add(parts[0]!, parts[1]!.replace(/\/$/, ''), '', '', 'host:port')
    if (options.length) return options
  }

  // Also accept four columns and two pairs, e.g. host:port user:pass.
  for (const delimiter of [/\s*[|;,]\s*/, /\s+/]) {
    const columns = body.split(delimiter)
    if (columns.length === 2) {
      pair(columns[0]!, columns[1]!, true)
      pair(columns[1]!, columns[0]!, false)
      if (options.length) return options
    }
    if (columns.length === 4 && parts.length < 4) return fields(columns)
  }
  return fields(parts)

  function fields(values: string[]) {
    if (values.length < 4) return []
    // In a flat string only the password can contain the separator.
    const hasAddress = values.some(s => hostKind(s.trim()) === 2)
    for (const order of orders) {
      const names = order.split(':')
      const start = names.indexOf('pass')
      const end = start + values.length - 3
      const parts = [...values.slice(0,start), values.slice(start,end).join(':'), ...values.slice(end)]
      const host = parts[names.indexOf('host')]!.trim()
      const number = parts[names.indexOf('port')]!.trim()
      const username = parts[names.indexOf('user')]!.trim()
      if (hasAddress && hostKind(host) !== 2) continue
      add(host, number, username, parts[start]!, order)
    }
    return options
  }
}
