import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderPane } from '../../hooks/view.js'

const el = Object.fromEntries(['Text', 'Box', 'Button'].map((name) => [name, (props) => ({ name, ...props })]))
const textOf = (node) => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join(' ')
const state = (accounts, claudeNative) => ({
  tab: 'limits', range: '7d', group: 'model', limits: { accounts }, claudeNative,
  width: 100, nowMs: Date.now(), timeZone: 'UTC', act: {},
})
const native = [{ id: 'five_hour', label: 'Session', kind: 'session', usedPercent: 23 }]

test('shows native session limits alongside a failed Claude hub account', () => {
  const output = textOf(renderPane(el, state([{ provider: 'claude', label: 'hub account', error: 'HTTP 401', windows: [] }], native)))
  assert.match(output, /HTTP 401/)
  assert.match(output, /this session/)
  assert.match(output, /77% left/)
})

test('does not duplicate native limits when a Claude hub account has windows', () => {
  const output = textOf(renderPane(el, state([{ provider: 'claude', label: 'hub account', windows: native }], native)))
  assert.doesNotMatch(output, /this session/)
})
