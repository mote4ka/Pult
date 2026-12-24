import { expect, it } from 'vitest'
import { closeTab, moveTab, reconcile } from './chatTabs'

it('orders tabs, splits on either edge, and removes empty panes after a move', () => {
  const ids = ['a','b','c','d']
  let layout = reconcile(undefined, ids, 'a')
  layout = moveTab(layout, 'a', 0, 3)
  expect(layout.panes[0]?.tabs).toEqual(['b','c','a','d'])
  layout = moveTab(layout, 'c', 0, 'right')
  layout = moveTab(layout, 'b', 0, 'left')
  expect(layout.panes.map(p => p.tabs)).toEqual([['b'], ['a','d'], ['c']])
  layout = moveTab(layout, 'b', 2, 0)
  expect(layout.panes).toEqual([{tabs:['a','d'],active:'a'}, {tabs:['b','c'],active:'b'}])
  expect(layout.focus).toBe('b')
  expect(moveTab(layout, 'foreign', 1, 0)).toBe(layout)
})

it('remembers closed tabs until selected, discards archived ids and opens new chats in the focused pane', () => {
  const ids = ['a','b','c']
  let layout = moveTab(reconcile(undefined, ids, 'a'), 'c', 0, 'right')
  layout = closeTab(layout, 'b')
  layout = reconcile(layout, [...ids,'new'], 'new')
  expect(layout.panes.map(p => p.tabs)).toEqual([['a'], ['c','new']])
  layout = reconcile(layout, ids, 'b')
  expect(layout.closed).toEqual([])
  expect(layout.panes.map(p => p.active)).toEqual(['a','b'])
  layout = closeTab(layout, 'b')
  expect(layout.focus).toBe('c')
  layout = closeTab(layout, 'c')
  expect(layout.focus).toBe('a')
  expect(closeTab(layout, 'a')).toBe(layout)
  expect(reconcile(layout, [], '')).toEqual({panes:[],closed:[],focus:''})
})

it('never displays one chat twice even if a saved layout contains duplicates', () => {
  const pane = {tabs:['c','c','gone'],active:'gone'}
  const result = reconcile({panes:[pane, pane],closed:['a'],focus:'gone'}, ['a','c'], 'a')
  expect(result.panes).toEqual([{tabs:['c','a'],active:'a'}])
})
