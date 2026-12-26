const key = 'pult.subagents.max'
let fallback = 4

export function subagentLimit() {
  try {
    const value = Number(localStorage.getItem(key))
    return Number.isInteger(value) && value >= 1 && value <= 8 ? value : 4
  } catch { return fallback }
}

export function saveSubagentLimit(value: number) {
  if (!Number.isInteger(value) || value < 1 || value > 8) return
  fallback = value
  try { localStorage.setItem(key, String(value)) } catch { /* session only */ }
}
