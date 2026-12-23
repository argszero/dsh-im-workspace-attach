import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MODES,
  DEFAULT_SKIP_ORIGINS,
  DEFAULTS,
  resolveSettings,
  createWatcher,
  inject,
  apply,
} from '../lib/index.js'

class FakeWorkspace {
  constructor(path, id) {
    this.id = id ?? `ws-${path}`
    this.path = path
    this.sessionIds = []
    this.attachCalls = []
    this.attachError = null
  }

  async attachSession(id) {
    this.attachCalls.push(id)
    if (this.attachError) throw this.attachError
    if (this.sessionIds.includes(id)) return
    this.sessionIds.unshift(id)
  }
}

class FakeRegistry {
  constructor(workspaces = [], archived = []) {
    this.workspaces = workspaces
    this.archived = archived
    this.resolveCalls = []
    this.resolveError = null
  }

  get archivedSessionIds() {
    return this.archived
  }

  async resolveByPath(path) {
    this.resolveCalls.push(path)
    if (this.resolveError) throw this.resolveError
    return this.workspaces.find((w) => w.path === path)
  }
}

function fakeCtx({ registry, live = [], sessionsMissing = false, onSessionsRead = null } = {}) {
  const handlers = new Map()
  const logged = []
  const reads = []
  const ctx = {
    get(name) {
      reads.push(name)
      if (name === 'workspaceRegistry') return registry
      if (name === 'sessions') {
        if (onSessionsRead) onSessionsRead()
        if (sessionsMissing) return undefined
        return { list: () => live }
      }
      return undefined
    },
    on(event, fn) {
      handlers.set(event, fn)
      return () => handlers.delete(event)
    },
    logger: {
      info: (message) => logged.push(['info', message]),
      warn: (message) => logged.push(['warn', message]),
    },
  }
  return { ctx, handlers, logged, reads }
}

function imSession(id, cwd, extra = {}) {
  return { id, header: { id, cwd, ...extra } }
}

test('constants: MODES, DEFAULT_SKIP_ORIGINS and DEFAULTS are frozen with the documented values', () => {
  assert.deepEqual([...MODES], ['attach', 'observe', 'off'])
  assert.deepEqual([...DEFAULT_SKIP_ORIGINS], ['subagent', 'side'])
  assert.equal(DEFAULTS.mode, 'attach')
  assert.equal(DEFAULTS.log, true)
  assert.equal(DEFAULTS.sweepLive, true)
  assert.ok(Object.isFrozen(MODES))
  assert.ok(Object.isFrozen(DEFAULT_SKIP_ORIGINS))
  assert.ok(Object.isFrozen(DEFAULTS))
})

test('resolveSettings: empty config yields every default', () => {
  const settings = resolveSettings()
  assert.deepEqual(settings, {
    mode: 'attach',
    log: true,
    skipOrigins: ['subagent', 'side'],
    sweepLive: true,
  })
})

test('resolveSettings: explicit values are kept and skipOrigins is copied', () => {
  const input = ['side']
  const settings = resolveSettings({ mode: 'observe', log: false, skipOrigins: input, sweepLive: false })
  assert.equal(settings.mode, 'observe')
  assert.equal(settings.log, false)
  assert.equal(settings.sweepLive, false)
  assert.deepEqual(settings.skipOrigins, ['side'])
  input.push('subagent')
  assert.deepEqual(settings.skipOrigins, ['side'])
})

test('resolveSettings: rejects an unknown key', () => {
  assert.throws(() => resolveSettings({ mode: 'attach', skipOrigin: ['side'] }), /im-workspace-attach: unknown setting "skipOrigin"/)
})

test('resolveSettings: rejects a bad mode', () => {
  assert.throws(() => resolveSettings({ mode: 'attatch' }), /im-workspace-attach: mode must be one of attach, observe, off/)
  assert.throws(() => resolveSettings({ mode: 1 }), /mode must be one of/)
})

test('resolveSettings: rejects non-boolean log and sweepLive', () => {
  assert.throws(() => resolveSettings({ log: 'yes' }), /im-workspace-attach: log must be a boolean/)
  assert.throws(() => resolveSettings({ sweepLive: 1 }), /im-workspace-attach: sweepLive must be a boolean/)
})

test('resolveSettings: rejects a non-array or non-string skipOrigins', () => {
  assert.throws(() => resolveSettings({ skipOrigins: 'side' }), /skipOrigins must be an array of strings/)
  assert.throws(() => resolveSettings({ skipOrigins: [''] }), /skipOrigins must contain non-empty strings/)
  assert.throws(() => resolveSettings({ skipOrigins: [3] }), /skipOrigins must contain non-empty strings/)
})

test('resolveSettings: rejects a non-object config', () => {
  assert.throws(() => resolveSettings('attach'), /config must be a plain object/)
  assert.throws(() => resolveSettings([]), /config must be a plain object/)
  assert.throws(() => resolveSettings(5), /config must be a plain object/)
})

test('consider: attaches a session whose cwd matches a registered workspace', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-1', '/work/project'))

  assert.equal(outcome.kind, 'attached')
  assert.equal(outcome.workspaceId, workspace.id)
  assert.equal(outcome.path, '/work/project')
  assert.deepEqual(workspace.sessionIds, ['im-1'])
  assert.equal(workspace.attachCalls.length, 1)
  assert.equal(watcher.counters.attached, 1)
  assert.ok(logged.some(([level, msg]) => level === 'info' && msg.includes('attached session im-1 to workspace')))
})

test('consider: a cwd with no registered workspace is left alone and counted unregistered', async () => {
  const registry = new FakeRegistry([])
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-2', '/work/elsewhere'))

  assert.equal(outcome.kind, 'unregistered')
  assert.equal(outcome.reason, 'no-workspace')
  assert.equal(watcher.counters.unregistered, 1)
  assert.equal(watcher.counters.attached, 0)
  assert.deepEqual(logged, [])
})

test('consider: a session without a cwd is skipped before the registry is read', async () => {
  const registry = new FakeRegistry([])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider({ id: 'im-3', header: { id: 'im-3' } })

  assert.equal(outcome.kind, 'skipped')
  assert.equal(outcome.reason, 'no-cwd')
  assert.equal(watcher.counters.skipped, 1)
  assert.deepEqual(registry.resolveCalls, [])
})

test('consider: subagent sessions are skipped without touching the registry', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('sub-1', '/work/project', { origin: 'subagent' }))

  assert.equal(outcome.kind, 'skipped')
  assert.equal(outcome.reason, 'origin:subagent')
  assert.deepEqual(registry.resolveCalls, [])
  assert.deepEqual(workspace.sessionIds, [])
})

test('consider: side sessions are skipped without touching the registry', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('side-1', '/work/project', { origin: 'side' }))

  assert.equal(outcome.kind, 'skipped')
  assert.equal(outcome.reason, 'origin:side')
  assert.deepEqual(registry.resolveCalls, [])
})

test('consider: rewind sessions are attached like ordinary sessions', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('rw-1', '/work/project', { origin: 'rewind' }))

  assert.equal(outcome.kind, 'attached')
  assert.deepEqual(workspace.sessionIds, ['rw-1'])
})

test('consider: a session already in the workspace is not attached twice', async () => {
  const workspace = new FakeWorkspace('/work/project')
  workspace.sessionIds.push('im-4')
  const registry = new FakeRegistry([workspace])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-4', '/work/project'))

  assert.equal(outcome.kind, 'already-member')
  assert.equal(watcher.counters.alreadyMember, 1)
  assert.equal(watcher.counters.attached, 0)
  assert.equal(workspace.attachCalls.length, 0)
})

test('consider: archived sessions are skipped before resolveByPath', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')], ['im-5'])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-5', '/work/project'))

  assert.equal(outcome.kind, 'skipped')
  assert.equal(outcome.reason, 'archived')
  assert.deepEqual(registry.resolveCalls, [])
})

test('consider: observe mode counts and logs a would-attach without calling attachSession', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, { mode: 'observe' })

  const outcome = await watcher.consider(imSession('im-6', '/work/project'))

  assert.equal(outcome.kind, 'would-attach')
  assert.equal(watcher.counters.wouldAttach, 1)
  assert.equal(watcher.counters.attached, 0)
  assert.equal(workspace.attachCalls.length, 0)
  assert.deepEqual(workspace.sessionIds, [])
  assert.ok(logged.some(([level, msg]) => level === 'info' && msg.includes('would attach session im-6')))
})

test('consider: a rejecting attachSession is counted failed, warned, and never thrown', async () => {
  const workspace = new FakeWorkspace('/work/project')
  workspace.attachError = new Error("its cwd resolves to '/work/other'")
  const registry = new FakeRegistry([workspace])
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-7', '/work/project'))

  assert.equal(outcome.kind, 'failed')
  assert.equal(outcome.reason, 'attach')
  assert.equal(watcher.counters.failed, 1)
  assert.equal(watcher.counters.attached, 0)
  assert.ok(logged.some(([level, msg]) => level === 'warn' && msg.includes('could not attach session im-7') && msg.includes("its cwd resolves to")))
})

test('consider: a rejecting resolveByPath is counted failed, warned, and never thrown', async () => {
  const registry = new FakeRegistry([])
  registry.resolveError = new Error('ENOENT')
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-8', '/work/gone'))

  assert.equal(outcome.kind, 'failed')
  assert.equal(outcome.reason, 'resolve')
  assert.equal(watcher.counters.failed, 1)
  assert.ok(logged.some(([level, msg]) => level === 'warn' && msg.includes('could not resolve workspace')))
})

test('consider: a context without workspaceRegistry reports no-registry', async () => {
  const { ctx } = fakeCtx({})
  const watcher = createWatcher(ctx, {})

  const outcome = await watcher.consider(imSession('im-9', '/work/project'))

  assert.equal(outcome.kind, 'no-registry')
  assert.equal(watcher.counters.failed, 0)
})

test('consider: a custom skipOrigins list overrides the default', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, { skipOrigins: ['subagent'] })

  const side = await watcher.consider(imSession('side-2', '/work/project', { origin: 'side' }))
  const sub = await watcher.consider(imSession('sub-2', '/work/project', { origin: 'subagent' }))

  assert.equal(side.kind, 'attached')
  assert.equal(sub.kind, 'skipped')
  assert.deepEqual(workspace.sessionIds, ['side-2'])
})

test('consider: log false silences the attach line but still warns on failure', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const bad = new FakeWorkspace('/work/bad')
  bad.attachError = new Error('nope')
  const registry = new FakeRegistry([workspace, bad])
  const { ctx, logged } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, { log: false })

  await watcher.consider(imSession('im-10', '/work/project'))
  await watcher.consider(imSession('im-11', '/work/bad'))

  assert.equal(watcher.counters.attached, 1)
  assert.deepEqual(logged.map(([level]) => level), ['warn'])
})

test('consider: two calls for the same session attach once, then count already-member', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const first = await watcher.consider(imSession('im-12', '/work/project'))
  const second = await watcher.consider(imSession('im-12', '/work/project'))

  assert.equal(first.kind, 'attached')
  assert.equal(second.kind, 'already-member')
  assert.equal(workspace.attachCalls.length, 1)
  assert.deepEqual(workspace.sessionIds, ['im-12'])
})

test('consider: a hostile header getter is caught and counted failed', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})
  const hostile = {
    id: 'im-13',
    get header() {
      throw new Error('boom')
    },
  }

  const outcome = await watcher.consider(hostile)

  assert.equal(outcome.kind, 'failed')
  assert.equal(outcome.reason, 'inspect')
  assert.equal(watcher.counters.failed, 1)
})

test('consider: a session without a header, or without an id, is skipped', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx } = fakeCtx({ registry })
  const watcher = createWatcher(ctx, {})

  const noHeader = await watcher.consider({ id: 'im-14' })
  const noId = await watcher.consider({ header: { cwd: '/work/project' } })

  assert.equal(noHeader.kind, 'skipped')
  assert.equal(noHeader.reason, 'no-header')
  assert.equal(noId.kind, 'skipped')
  assert.equal(noId.reason, 'no-id')
  assert.equal(watcher.counters.skipped, 2)
  assert.deepEqual(registry.resolveCalls, [])
})

test('apply: registers a session/created listener, and the listener attaches the session', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const { ctx, handlers } = fakeCtx({ registry })

  const watcher = apply(ctx, { sweepLive: false })

  assert.ok(watcher)
  assert.equal(typeof handlers.get('session/created'), 'function')
  handlers.get('session/created')(imSession('im-15', '/work/project'))
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(workspace.sessionIds, ['im-15'])
  assert.equal(watcher.counters.attached, 1)
})

test('apply: mode off registers no listener and never reads the session store', () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx, handlers, reads } = fakeCtx({ registry })

  const returned = apply(ctx, { mode: 'off' })

  assert.equal(returned, undefined)
  assert.equal(handlers.size, 0)
  assert.ok(!reads.includes('sessions'))
})

test('apply: sweepLive attaches sessions already live in the session store', async () => {
  const workspace = new FakeWorkspace('/work/project')
  const registry = new FakeRegistry([workspace])
  const live = [imSession('im-16', '/work/project'), imSession('im-17', '/work/elsewhere')]
  const { ctx } = fakeCtx({ registry, live })

  const watcher = apply(ctx, { sweepLive: true })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual(workspace.sessionIds, ['im-16'])
  assert.equal(watcher.counters.attached, 1)
  assert.equal(watcher.counters.unregistered, 1)
})

test('apply: sweepLive false never reads the session store', () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx, reads } = fakeCtx({ registry, live: [imSession('im-18', '/work/project')] })

  apply(ctx, { sweepLive: false })

  assert.ok(!reads.includes('sessions'))
  assert.deepEqual(registry.resolveCalls, [])
})

test('apply: store.list return value is used even when it is not an array', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx } = fakeCtx({ registry })
  const originalGet = ctx.get
  ctx.get = (name) => (name === 'sessions' ? { list: () => undefined } : originalGet(name))

  await createWatcher(ctx, {}).sweepLive()

  assert.deepEqual(registry.resolveCalls, [])
})

test('sweepLive: a missing session store returns zero without throwing', async () => {
  const registry = new FakeRegistry([new FakeWorkspace('/work/project')])
  const { ctx, logged } = fakeCtx({ registry, sessionsMissing: true })
  const watcher = createWatcher(ctx, {})

  const attached = await watcher.sweepLive()

  assert.equal(attached, 0)
  assert.deepEqual(logged, [])
})

test('inject names the workspace registry seam', () => {
  assert.deepEqual([...inject], ['workspaceRegistry'])
})
