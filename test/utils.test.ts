import { describe, expect, it } from 'vitest'

import { firstNonEmpty } from '../extensions/utils.ts'

describe('firstNonEmpty', () => {
  it('returns the first non-empty trimmed string', () => {
    expect(firstNonEmpty('  ', undefined, null, ' alpha ', 'beta')).toBe('alpha')
  })

  it('returns undefined when all values are empty', () => {
    expect(firstNonEmpty('', '   ', undefined, null)).toBeUndefined()
  })
})
