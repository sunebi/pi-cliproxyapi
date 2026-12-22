import type { ExtensionContext } from '@earendil-works/pi-coding-agent'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { fake, fakePi } from './fixtures.ts'
import { pauseController } from './pause.ts'
import tpsExtension from './tps.ts'

afterEach(() => {
  pauseController.setEnabled(false)
  vi.useRealTimers()
})

describe('elapsed timer', () => {
  it('keeps the active request elapsed until it settles after pause', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    pauseController.setEnabled(false)

    const setStatus = vi.fn()
    const notify = vi.fn()
    const { pi, emit } = fakePi()

    const ctx = fake<ExtensionContext>({
      hasUI: true,
      mode: 'tui',
      ui: {
        notify,
        setStatus,
        theme: {
          fg: (_color: string, text: string) => text,
        },
      },
    })

    tpsExtension(pi)
    await emit('before_agent_start', {}, ctx)
    await vi.advanceTimersByTimeAsync(1000)
    pauseController.setEnabled(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(setStatus).toHaveBeenLastCalledWith('tps', 'Elapsed 6s')

    await emit('agent_settled', {}, ctx)
    expect(setStatus).toHaveBeenLastCalledWith('tps', 'Elapsed 6s')
    await vi.advanceTimersByTimeAsync(2000)
    expect(setStatus).toHaveBeenLastCalledWith('tps', 'Elapsed 6s')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining(', 6.0s'), 'info')
  })

  it('ignores late agent events after session shutdown', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    pauseController.setEnabled(false)

    const setStatus = vi.fn()
    const notify = vi.fn()
    const { pi, emit } = fakePi()

    const ui = {
      notify,
      setStatus,
      theme: {
        fg: (_color: string, text: string) => text,
      },
    }

    const activeCtx = fake<ExtensionContext>({ hasUI: true, mode: 'tui', ui })
    const shutdownCtx = fake<ExtensionContext>({ hasUI: true, mode: 'tui', ui })

    const staleCtx = new Proxy({} as ExtensionContext, {
      get() {
        throw new Error('stale context')
      },
    })

    tpsExtension(pi)
    await emit('before_agent_start', {}, activeCtx)
    await emit('session_shutdown', {}, shutdownCtx)

    await expect(emit('agent_end', { messages: [] }, staleCtx)).resolves.toBeUndefined()
    await expect(emit('agent_settled', {}, staleCtx)).resolves.toBeUndefined()
    expect(setStatus).toHaveBeenLastCalledWith('tps', undefined)
  })
})
