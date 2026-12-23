/** Values the `mode` setting accepts. */
export declare const MODES: readonly ['attach', 'observe', 'off']

/** Session origins this package does not attach by default. */
export declare const DEFAULT_SKIP_ORIGINS: readonly ['subagent', 'side']

/** Defaults for every setting. */
export declare const DEFAULTS: Readonly<{
  mode: 'attach'
  log: true
  skipOrigins: typeof DEFAULT_SKIP_ORIGINS
  sweepLive: true
}>

/** Accepted values for `mode`. */
export type AttachMode = 'attach' | 'observe' | 'off'

/** Raw configuration as written in a mount row. */
export interface AttachConfig {
  /** `attach` attaches; `observe` only counts and logs; `off` mounts nothing. */
  mode?: AttachMode
  /** Whether each attach or would-attach is reported through the plugin logger. */
  log?: boolean
  /** Session origins left alone; defaults to `['subagent', 'side']`. */
  skipOrigins?: string[]
  /** Consider sessions already live at mount time; defaults to `true`. */
  sweepLive?: boolean
}

/** Configuration with every default applied. */
export interface AttachSettings {
  mode: AttachMode
  log: boolean
  skipOrigins: string[]
  sweepLive: boolean
}

/** Counters accumulated since the watcher was created. */
export interface AttachCounters {
  attached: number
  wouldAttach: number
  alreadyMember: number
  unregistered: number
  skipped: number
  failed: number
}

/** What one `consider()` call decided. */
export type AttachOutcomeKind =
  | 'attached'
  | 'would-attach'
  | 'already-member'
  | 'unregistered'
  | 'skipped'
  | 'failed'
  | 'no-registry'

/** The outcome of one `consider()` call. */
export interface AttachOutcome {
  /** Which branch the decision took. */
  kind: AttachOutcomeKind
  /** Why a skip or failure happened: `no-header`, `no-cwd`, `no-id`, `origin:<x>`, `archived`, `resolve`, `attach`, `inspect`, `no-workspace`. */
  reason?: string
  /** The session the decision was about, when it could be read. */
  sessionId?: string
  /** The workspace id, when a workspace matched. */
  workspaceId?: string
  /** The workspace path, when a workspace matched. */
  path?: string
  /** The error, when the decision failed. */
  error?: unknown
}

/** What a mounted watcher reports and does. */
export interface AttachWatcher {
  /** The settings this watcher was created with. */
  readonly settings: AttachSettings
  /** Counters accumulated since creation. */
  readonly counters: AttachCounters
  /** Consider one session; never rejects. */
  consider(session: unknown): Promise<AttachOutcome>
  /** Consider every live session in the session store; returns how many were attached. */
  sweepLive(): Promise<number>
}

/** The workspace registry is the seam this plugin hangs on. */
export declare const inject: readonly ['workspaceRegistry']

/** Resolve a raw mount-row config into settings with every default applied. Throws TypeError on an invalid value. */
export declare function resolveSettings(config?: AttachConfig | null): AttachSettings

/** Create the watcher; settings are resolved from `config`. */
export declare function createWatcher(ctx: unknown, config?: AttachConfig | null): AttachWatcher

/** Mount the plugin: listen to session/created, and sweep live sessions once. Returns undefined in `off` mode. */
export declare function apply(ctx: unknown, config?: AttachConfig | null): AttachWatcher | undefined
