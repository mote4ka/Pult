import { expect, it } from 'vitest'
import { closeTab, moveTab, reconcile, resizeLayout } from './chatTabs'

it('opens only selected chats, ignoring other projects and background additions', () => {
  const ids = ['a','b','c']
  let layout = reconcile(undefined, ids, 'a')
  expect(layout.panes).toEqual([{tabs:['a'],active:'a'}])
  layout = reconcile(layout, ids, 'b')
  layout = reconcile(layout, [...ids, 'background'], 'a')
  expect(layout.panes).toEqual([{tabs:['a','b'],active:'a'}])
  expect(reconcile(layout, ['b'], '').panes).toEqual([{tabs:['b'],active:'b'}])
})

it('orders tabs, splits on either edge, and removes empty panes after a move', () => {
  const ids = ['a','b','c','d']
  let layout = reconcile({ panes:[{tabs:ids, active:'a'}], closed:[], focus:'a' }, ids, 'a')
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
  let layout = moveTab({panes:[{tabs:ids,active:'a'}],closed:[],focus:'a'}, 'c', 0, 'right')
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
  layout = closeTab(layout, 'a')
  expect(layout.panes).toEqual([])
  expect(layout.focus).toBe('')
  expect(reconcile(layout, ids, '')).toEqual(layout)
  expect(reconcile(layout, [], '')).toEqual({panes:[],closed:[],focus:''})
})

it('keeps preferred widths on tab changes and drops corrupt saved weights', () => {
  const panes = [{tabs:['a','b'],active:'a',weight:-55},{tabs:['c'],active:'c',weight:NaN}]
  const ids = ['a','b','c']
  const restored = reconcile({panes,closed:[],focus:'a'},ids,'a')
  expect(restored.panes.every(p=>p.weight===undefined)).toBe(true)
  expect(resizeLayout(restored,[200])).toBe(restored)
  expect(resizeLayout(restored,[300,Infinity])).toBe(restored)
  const resized = resizeLayout(restored,[450,550])
  const swapped = moveTab(resized,'a',1,0)
  expect(swapped.panes.map(p=>p.weight)).toEqual([900,1100])
  expect(reconcile(swapped,ids,'c').panes.map(p=>p.weight)).toEqual([900,1100])
  expect(closeTab(swapped,'a').panes.map(p=>p.weight)).toEqual([900,1100])
})

it('never displays one chat twice even if a saved layout contains duplicates', () => {
  const pane = {tabs:['c','c','gone'],active:'gone'}
  const result = reconcile({panes:[pane, pane],closed:['a'],focus:'gone'}, ['a','c'], 'a')
  expect(result.panes).toEqual([{tabs:['c','a'],active:'a'}])
})
