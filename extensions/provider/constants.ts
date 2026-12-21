export const DEFAULT_AUTO_RECOVERY_DELAY_MS = 60_000
export const MAX_AUTO_RECOVERY_DELAY_MS = 300_000

export const COMPAT_COORDINATOR_KEY = Symbol.for('pi-cliproxyapi-provider.compat-coordinator')
export const COMPAT_SOURCE_ID = 'pi-cliproxyapi-provider-global'

/** pi throws this from the context of a session that was replaced or reloaded. */
export const STALE_CONTEXT_ERROR = 'is stale after session replacement or reload'
