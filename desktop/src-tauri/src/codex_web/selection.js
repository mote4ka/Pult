// This expression runs once per explicit request. It has no Pult input,
// message bridge, event listener, storage access or clipboard fallback.
(() => {
  const blocked = {kind:'blocked'}
  if (location.origin !== 'https://chatgpt.com' || location.pathname.includes('%') ||
      !/^\/(?:codex(?:\/|$)|c\/|g\/[^/]+\/c\/|$)/.test(location.pathname) ||
      /(?:^|\/)(?:auth|login|signup|oauth|device|callback|settings)(?:\/|$)/i.test(location.pathname)) return blocked
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return {kind:'empty'}
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const owner = node.nodeType === 1 ? node : node.parentElement
  const fields = 'input,textarea,select,[contenteditable],[role="textbox"],[autocomplete],form'
  if (!owner || owner.closest(fields) || document.activeElement?.matches(fields)) return blocked
  for (const field of owner.querySelectorAll(fields)) {
    if (range.intersectsNode(field)) return blocked
  }
  const text = selection.toString().trim()
  if (!text) return {kind:'empty'}
  if (text.length > 32000) return {kind:'long'}
  return {kind:'text', text}
})()
