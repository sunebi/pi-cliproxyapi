export function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) {
      return value.trim()
    }
  }
  return undefined
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined
}

/** Session id used to key pi-ai's reused Codex WebSocket. */
export function resolveSessionId(source?: {
  sessionId?: unknown
  sessionManager?: { getSessionId?: () => unknown }
}): string | undefined {
  const fromManager = source?.sessionManager?.getSessionId?.()

  if (typeof fromManager === 'string' && fromManager.trim()) {
    return fromManager
  }

  if (typeof source?.sessionId === 'string' && source.sessionId.trim()) {
    return source.sessionId
  }

  return undefined
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error)
    return error.message

  return String(error)
}

export function logWarn(message: string): void {
  console.warn(`[pi-cliproxyapi] ${message}`)
}

export function logInfo(message: string): void {
  // eslint-disable-next-line no-console
  console.info(`[pi-cliproxyapi] ${message}`)
}
