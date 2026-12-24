(async () => {
  const invoke = window.__TAURI_INTERNALS__.invoke
  const action = name => invoke('action', { name })
  const find = selector => document.querySelector(selector)
  const route = () => find('.route select:enabled')
  const wait = async (label, check) => {
    const start = performance.now()
    while (!(await check())) {
      if (performance.now() - start > 4000) throw Error(label)
      await new Promise(resolve => setTimeout(resolve, 8))
    }
  }
  const key = (key, code, ctrlKey = false) => document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, code, ctrlKey }))
  const p95 = values => values.sort((a, b) => a - b)[28]
  const result = { samples: 30 }
  try {
    await wait('two profiles', () => route()?.querySelectorAll('option:enabled').length === 2 && find('.route .recipient'))
    // Tray navigation is deliberately ignored while a modal is open.
    // Complete onboarding on a clean profile or dismiss the notes after an upgrade.
    find('.theme-welcome[open] .welcome-confirm .primary')?.click()
    find('.release-notes[open] .primary')?.click()
    await wait('startup dialogs', () => !find('dialog[open]') && route())
    await action('accounts')
    await wait('tray accounts', () => find('.account-actions button'))
    key('1', 'Digit1', true)
    await wait('return to chat', route)
    for (const event of ['refresh', 'resume']) {
      const before = await action('reads')
      if (event === 'refresh') await action('refresh')
      else document.dispatchEvent(new Event('resume'))
      await wait(event, async () => (await action('reads')) >= before + 2)
    }
    const menu = [], activation = [], switches = []
    for (let i = 0; i < result.samples; i++) {
      activation.push(await action('cycle'))
      const start = performance.now()
      await action('search')
      await wait('tray search', () => document.activeElement.id === 'chat-search')
      menu.push(performance.now() - start)
      key('Escape', 'Escape')
      await wait('dismiss search', () => !find('#chat-search') && route())
      const next = route().value === 'a' ? 'b' : 'a'
      route().value = next
      route().dispatchEvent(new Event('change', { bubbles: true }))
      await wait('handoff', () => find('.handoff[open] .primary:enabled'))
      const confirm = performance.now()
      find('.handoff .primary').click()
      await wait('new recipient', () => !find('.handoff') && route()?.value === next &&
        find('.route .recipient')?.textContent.startsWith(next))
      switches.push(performance.now() - confirm)
    }
    result.searchP95ms = p95(menu)
    result.showP95ms = p95(activation)
    result.switchP95ms = p95(switches)
    result.idle = await action('idle')
    if (result.searchP95ms > 200 || result.showP95ms > 2000) throw Error('Latency budget exceeded')
  } catch (error) {
    result.error = String(error)
  }
  await invoke('finish', { result })
})()
