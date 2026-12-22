import { describe, expect, it } from 'vitest'

import { firstNonEmpty, resolveSessionId } from './utils.ts'

describe('firstNonEmpty', () => {
  it('returns the first non-empty trimmed string', () => {
    expect(firstNonEmpty('  ', undefined, null, ' alpha ', 'beta')).toBe('alpha')
  })

  it('returns undefined when all values are empty', () => {
    expect(firstNonEmpty('', '   ', undefined, null)).toBeUndefined()
  })
})

describe('resolveSessionId', () => {
  it('prefers sessionManager.getSessionId over a stale sessionId field', () => {
    expect(
      resolveSessionId({
        sessionId: 'stale',
        sessionManager: {
          getSessionId: () => 'current',
        },
      }),
    ).toBe('current')
  })

  it('falls back to sessionId when sessionManager is unavailable', () => {
    expect(resolveSessionId({ sessionId: 'fallback' })).toBe('fallback')
    expect(resolveSessionId({})).toBeUndefined()
  })
})
