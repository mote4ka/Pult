import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { describe, workspace } from '../ipc/workspace'
import { publish } from './workspace'
import { followAgent, useStreams } from './streams'

export type AgentTask = {
  chat: string, operation: string, project: string, profile: string,
  started: number, running: boolean, cancelled: boolean, turn: number | null,
}

interface Agents { tasks: AgentTask[], error: string, capacity: number }
export const useAgents = create<Agents>(() => ({ tasks: [], error: '', capacity:2 }))

export async function setCapacity(value?: number) {
  try {
    const capacity = await invoke<number>('agent_capacity', { capacity: value ?? null })
    useAgents.setState({ capacity })
  } catch (e) { useAgents.setState({ error:describe(e) }) }
}

export async function stopAgent(operation: string) {
  try {
    await invoke('cancel_agent', { operation })
    useAgents.setState(s => ({
      tasks: s.tasks.map(task => task.operation === operation ? { ...task, cancelled: true } : task),
      error: '',
    }))
  } catch (e) { useAgents.setState({ error: describe(e) }) }
}

export async function refreshAgents() {
  const tasks = await invoke<AgentTask[]>('agent_tasks')
  const previous = useAgents.getState().tasks
  const ended = previous.filter(t => !tasks.some(n => n.operation === t.operation)
    && useStreams.getState().jobs[t.chat]?.operation !== t.operation)
  const submitted = tasks.some(t => t.turn && !previous.some(p => p.operation === t.operation && p.turn)
    && !useStreams.getState().jobs[t.chat])
  if (ended.length || submitted) {
    // A worker can finish after the original WebView has gone. A placeholder
    // and its completed reply have the same row count, so invalidate the view.
    publish(await workspace())
    useStreams.setState(s => {
      const status = { ...s.status }
      let view = s.view
      let side = s.side
      for (const t of ended) {
        if (s.jobs[t.chat] || tasks.some(n => n.chat === t.chat)) continue
        if (view?.id === t.chat) view = { id: t.chat, rows: [], invalidate: t.operation }
        else if (side?.id === t.chat) side = { id:t.chat, rows:[], invalidate:t.operation }
        else status[t.chat] = 'unread'
      }
      return { status, view, side }
    })
  }
  if (JSON.stringify(tasks) !== JSON.stringify(previous) || useAgents.getState().error) {
    useAgents.setState({ tasks, error: '' })
  }
}

// One observer per WebView. Discovery has no path to submit or resume a turn.
export function observeAgents() {
  let timer: ReturnType<typeof setTimeout> | undefined
  let polling = false
  let stopped = false
  async function poll() {
    if (polling || stopped) return
    clearTimeout(timer)
    polling = true
    try {
      await refreshAgents()
      for (const task of useAgents.getState().tasks) {
        if (task.running && !task.cancelled) void followAgent(task)
      }
    }
    catch (e) { useAgents.setState({ error: describe(e) }) }
    finally {
      polling = false
      if (!stopped) timer = setTimeout(poll, useAgents.getState().tasks.length ||
        Object.values(useStreams.getState().jobs).some(j => j?.background) ? 1200 : 10000)
    }
  }
  const inFlight = () => Object.values(useStreams.getState().jobs).filter(j => j?.background).length
  let count = inFlight()
  const unsubscribe = useStreams.subscribe(() => {
    const next = inFlight()
    if (count === next) return
    count = next
    clearTimeout(timer)
    timer = setTimeout(poll, 300)
  })
  window.addEventListener('focus', poll)
  void setCapacity()
  void poll()
  return () => {
    stopped = true
    unsubscribe()
    clearTimeout(timer)
    window.removeEventListener('focus', poll)
  }
}
