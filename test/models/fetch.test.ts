import { describe, expect, it } from 'vitest'

import { isUnauthorizedModelsError, ModelsHttpError } from '../../extensions/models/fetch.ts'

describe('modelsHttpError', () => {
  it('detects unauthorized status', () => {
    const unauthorized = new ModelsHttpError(401, 'Unauthorized', 'nope')
    const forbidden = new ModelsHttpError(403, 'Forbidden', '')

    expect(isUnauthorizedModelsError(unauthorized)).toBe(true)
    expect(isUnauthorizedModelsError(forbidden)).toBe(false)
    expect(isUnauthorizedModelsError(new Error('401'))).toBe(false)
    expect(unauthorized.message).toContain('401')
  })
})
