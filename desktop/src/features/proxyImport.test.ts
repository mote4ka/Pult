import { describe, expect, it } from 'vitest'
import { parseProxyLine } from './proxyImport'

describe('quick proxy import', () => {
  it.each([
    '192.0.2.7:1080:alice:example',
    'alice:example:192.0.2.7:1080',
    '192.0.2.7:1080@alice:example',
    'alice:example@192.0.2.7:1080',
    '192.0.2.7:1080 alice:example',
    '192.0.2.7:alice:example:1080',
    '1080:192.0.2.7:alice:example',
    'alice:192.0.2.7:1080:example',
    '192.0.2.7 | 1080 | alice | example',
    'alice;example;192.0.2.7;1080',
    'alice\texample\t192.0.2.7\t1080',
    '  SOCKS5://alice:example@192.0.2.7:1080/\n',
  ])('parses %s', line => {
    const options = parseProxyLine(line, 'socks5')
    expect(options).toHaveLength(1)
    expect(options[0]).toMatchObject({
      protocol:'socks5', address:'192.0.2.7:1080', username:'alice', password:'example',
    })
  })

  it('handles bracketed IPv6, URL encoding, extra colons, @ and literal percent signs', () => {
    expect(parseProxyLine('https://my%40user:a%3Ab%2F%40%25@[::1]:443/', 'http')[0])
      .toMatchObject({protocol:'https',address:'[::1]:443',username:'my@user',password:'a:b/@%'})
    expect(parseProxyLine('[2001:db8::1]:3128:alice:a:b@c%30','http')[0])
      .toMatchObject({address:'[2001:db8::1]:3128',username:'alice',password:'a:b@c%30'})
    expect(parseProxyLine('user:p:a:ss:proxy.example:123','http')[0])
      .toMatchObject({password:'p:a:ss',username:'user',address:'proxy.example:123'})
    expect(parseProxyLine('socks5h://host.test:1080','https')[0])
      .toMatchObject({username:'',password:'',protocol:'socks5h',address:'host.test:1080'})
  })

  it('returns choices instead of guessing when the password looks like a port', () => {
    const result = parseProxyLine('192.0.2.7:1080:demo:1234', 'https')
    expect(result.map(item => item.address)).toEqual(['192.0.2.7:1080','192.0.2.7:1234'])
    expect(result.map(item => item.password)).toEqual(['1234','demo'])
  })

  it.each([
    '', 'not-a-proxy', 'https://proxy.example', 'https://host:0', '127.0.0.1:65536:a:b',
    'http://user:%00@host:80', 'https://user:pass@host:443/path', 'abc://proxy:80',
    '192.0.2.7:123\n192.0.2.8:456', '999.1.1.1:543', '[not-an-ip]:44',
    'demo:' + 'a'.repeat(256) + '@host:8080', 'demo:123:pass',
  ])('rejects invalid input %#', value => {
    expect(parseProxyLine(value, 'socks5')).toEqual([])
  })
})
