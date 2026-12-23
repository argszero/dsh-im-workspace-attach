// @argszero/dsh-im-workspace-attach
// Listens to `session/created`, resolves the session header's cwd through
// ctx.workspaceRegistry.resolveByPath(), and calls attachSession() on the match.
// Mitigation only: the core fix belongs upstream (discussion #16337).

/** Values the `mode` setting accepts. */
export const MODES = Object.freeze(['attach', 'observe', 'off'])

/** Session origins this package does not attach by default. */
export const DEFAULT_SKIP_ORIGINS = Object.freeze(['subagent', 'side'])

/** Defaults for every setting. */
export const DEFAULTS = Object.freeze({
  mode: 'attach',
  log: true,
  skipOrigins: DEFAULT_SKIP_ORIGINS,
  sweepLive: true,
})

const KNOWN_KEYS = new Set(['mode', 'log', 'skipOrigins', 'sweepLive'])

function fail(message) {
  throw new TypeError(`im-workspace-attach: ${message}`)
}

/**
 * Resolve a raw mount-row config into settings with every default applied.
 * @param {unknown} config raw configuration written in a mount row
 * @returns {{mode: string, log: boolean, skipOrigins: string[], sweepLive: boolean}}
 */
export function resolveSettings(config) {
  if (config === undefined || config === null) config = {}
  if (typeof config !== 'object' || Array.isArray(config)) fail('config must be a plain object')
  for (const key of Object.keys(config)) {
    if (!KNOWN_KEYS.has(key)) fail(`unknown setting "${key}"`)
  }
  const mode = config.mode === undefined ? DEFAULTS.mode : config.mode
  if (typeof mode !== 'string' || !MODES.includes(mode)) fail(`mode must be one of ${MODES.join(', ')}`)
  const log = config.log === undefined ? DEFAULTS.log : config.log
  if (typeof log !== 'boolean') fail('log must be a boolean')
  let skipOrigins = config.skipOrigins
  if (skipOrigins === undefined) {
    skipOrigins = [...DEFAULT_SKIP_ORIGINS]
  } else {
    if (!Array.isArray(skipOrigins)) fail('skipOrigins must be an array of strings')
    for (const origin of skipOrigins) {
      if (typeof origin !== 'string' || origin.length === 0) fail('skipOrigins must contain non-empty strings')
    }
    skipOrigins = [...skipOrigins]
  }
  const sweepLive = config.sweepLive === undefined ? DEFAULTS.sweepLive : config.sweepLive
  if (typeof sweepLive !== 'boolean') fail('sweepLive must be a boolean')
  return { mode, log, skipOrigins, sweepLive }
}

function makeLogger(ctx, log) {
  const logger = ctx && typeof ctx === 'object' ? ctx.logger : undefined
  return {
    info(message) {
      if (log && logger && typeof logger.info === 'function') logger.info(message)
    },
    warn(message) {
      if (logger && typeof logger.warn === 'function') logger.warn(message)
    },
  }
}

function errorText(error) {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'unknown error'
  }
}

/**
 * Create the watcher: a session -> workspace attach attempt that never throws.
 * @param {unknown} ctx a Cordis context (only `get` and `logger` are read)
 * @param {unknown} config raw configuration, resolved here
 */
export function createWatcher(ctx, config) {
  const settings = resolveSettings(config)
  const logger = makeLogger(ctx, settings.log)
  const counters = {
    attached: 0,
    wouldAttach: 0,
    alreadyMember: 0,
    unregistered: 0,
    skipped: 0,
    failed: 0,
  }

  function readRegistry() {
    if (!ctx || typeof ctx.get !== 'function') return undefined
    try {
      return ctx.get('workspaceRegistry')
    } catch {
      return undefined
    }
  }

  /**
   * Consider one session for attachment. Never rejects and never throws
   * synchronously, because session/created treats a synchronous throw as a veto.
   * @param {unknown} session a Session (or a fake with `id` and `header`)
   */
  async function consider(session) {
    try {
      const header = session && typeof session === 'object' ? session.header : undefined
      if (!header || typeof header !== 'object') {
        counters.skipped++
        return { kind: 'skipped', reason: 'no-header' }
      }
      const origin = header.origin
      if (typeof origin === 'string' && settings.skipOrigins.includes(origin)) {
        counters.skipped++
        return { kind: 'skipped', reason: `origin:${origin}` }
      }
      const cwd = header.cwd
      if (typeof cwd !== 'string' || cwd.length === 0) {
        counters.skipped++
        return { kind: 'skipped', reason: 'no-cwd' }
      }
      const id = typeof session.id === 'string' && session.id.length > 0 ? session.id : header.id
      if (typeof id !== 'string' || id.length === 0) {
        counters.skipped++
        return { kind: 'skipped', reason: 'no-id' }
      }
      const registry = readRegistry()
      if (!registry || typeof registry.resolveByPath !== 'function') {
        return { kind: 'no-registry', sessionId: id }
      }
      let archived = false
      try {
        const ids = registry.archivedSessionIds
        archived = Array.isArray(ids) && typeof ids.includes === 'function' && ids.includes(id)
      } catch {
        archived = false
      }
      if (archived) {
        counters.skipped++
        return { kind: 'skipped', reason: 'archived', sessionId: id }
      }
      let workspace
      try {
        workspace = await registry.resolveByPath(cwd)
      } catch (error) {
        counters.failed++
        logger.warn(`im-workspace-attach: could not resolve workspace for session ${id} (cwd ${cwd}): ${errorText(error)}`)
        return { kind: 'failed', reason: 'resolve', sessionId: id, error }
      }
      if (!workspace || typeof workspace !== 'object') {
        counters.unregistered++
        return { kind: 'unregistered', reason: 'no-workspace', sessionId: id }
      }
      const workspaceId = typeof workspace.id === 'string' ? workspace.id : undefined
      const path = typeof workspace.path === 'string' ? workspace.path : cwd
      let member = false
      try {
        const ids = workspace.sessionIds
        member = Array.isArray(ids) && typeof ids.includes === 'function' && ids.includes(id)
      } catch {
        member = false
      }
      if (member) {
        counters.alreadyMember++
        return { kind: 'already-member', sessionId: id, workspaceId, path }
      }
      if (settings.mode === 'observe') {
        counters.wouldAttach++
        logger.info(`im-workspace-attach: would attach session ${id} to workspace ${workspaceId ?? path} (${path})`)
        return { kind: 'would-attach', sessionId: id, workspaceId, path }
      }
      try {
        await workspace.attachSession(id)
      } catch (error) {
        counters.failed++
        logger.warn(`im-workspace-attach: could not attach session ${id} to workspace ${workspaceId ?? path}: ${errorText(error)}`)
        return { kind: 'failed', reason: 'attach', sessionId: id, error }
      }
      counters.attached++
      logger.info(`im-workspace-attach: attached session ${id} to workspace ${workspaceId ?? path} (${path})`)
      return { kind: 'attached', sessionId: id, workspaceId, path }
    } catch (error) {
      counters.failed++
      logger.warn(`im-workspace-attach: could not inspect session: ${errorText(error)}`)
      return { kind: 'failed', reason: 'inspect', error }
    }
  }

  /**
   * Consider every session the live session store holds.
   * @returns {Promise<number>} how many sessions this sweep attached
   */
  async function sweepLive() {
    let list
    try {
      const store = ctx && typeof ctx.get === 'function' ? ctx.get('sessions') : undefined
      if (!store || typeof store.list !== 'function') return 0
      list = store.list()
    } catch (error) {
      logger.warn(`im-workspace-attach: could not list live sessions: ${errorText(error)}`)
      return 0
    }
    if (!Array.isArray(list)) return 0
    let attached = 0
    for (const session of list) {
      const outcome = await consider(session)
      if (outcome.kind === 'attached') attached++
    }
    return attached
  }

  return { settings, counters, consider, sweepLive }
}

/** The workspace registry is the seam this plugin hangs on. */
export const inject = ['workspaceRegistry']

/**
 * Mount the plugin: listen to session/created, and sweep live sessions once.
 * @param {unknown} ctx a Cordis context
 * @param {unknown} config raw configuration
 */
export function apply(ctx, config) {
  const settings = resolveSettings(config)
  if (settings.mode === 'off') return undefined
  const watcher = createWatcher(ctx, settings)
  ctx.on('session/created', (session) => {
    void watcher.consider(session)
  })
  if (settings.sweepLive) void watcher.sweepLive()
  return watcher
}
