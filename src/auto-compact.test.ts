import type { Api, AssistantMessage, Model } from '@earendil-works/pi-ai'
import type { ExtensionContext } from '@earendil-works/pi-coding-agent'

import type { CliproxyCodexStreamSimple } from './codex/load.ts'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isContextOverflow } from '@earendil-works/pi-ai'
import { SettingsManager } from '@earendil-works/pi-coding-agent'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  PROACTIVE_COMPACTION_ERROR_PREFIX,
  ProactiveCompactionController,
  shouldScheduleProactiveCompaction,
} from './auto-compact.ts'
import { fake, fakePi } from './fixtures.ts'

const CONTEXT_WINDOW = 372000

const RESERVE_TOKENS = 65536

const THRESHOLD = CONTEXT_WINDOW - RESERVE_TOKENS

/** OMP hosts hand out a key-value settings manager, sometimes from a promise, where pi has its own class. */
function mockSettingsManager(manager: unknown): void {
  const settings: { create: (...args: any[]) => unknown } = SettingsManager

  vi.spyOn(settings, 'create').mockReturnValue(manager)
}

function assistantMessage(
  totalTokens: number,
  stopReason: AssistantMessage['stopReason'] = 'toolUse',
): AssistantMessage {
  return {
    role: 'assistant',
    content:
      stopReason === 'toolUse'
        ? [
            {
              type: 'toolCall',
              id: 'call-1',
              name: 'read',
              arguments: { path: 'README.md' },
            },
          ]
        : [
            { type: 'text', text: 'done' },
          ],
    api: 'openai-codex-responses',
    provider: 'cliproxyapi',
    model: 'gpt-5.6-sol',
    usage: {
      input: 100,
      output: 20,
      cacheRead: Math.max(0, totalTokens - 120),
      cacheWrite: 0,
      totalTokens,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason,
    timestamp: Date.now(),
  }
}

describe('proactive compaction threshold', () => {
  it('schedules an over-threshold tool turn', () => {
    expect(
      shouldScheduleProactiveCompaction(assistantMessage(THRESHOLD + 1), THRESHOLD + 1, CONTEXT_WINDOW, {
        enabled: true,
        reserveTokens: RESERVE_TOKENS,
      }),
    ).toBe(true)
  })

  it('uses the same strict threshold as pi', () => {
    expect(
      shouldScheduleProactiveCompaction(assistantMessage(THRESHOLD), THRESHOLD, CONTEXT_WINDOW, {
        enabled: true,
        reserveTokens: RESERVE_TOKENS,
      }),
    ).toBe(false)
  })

  it('does not interrupt completed responses or disabled compaction', () => {
    expect(
      shouldScheduleProactiveCompaction(assistantMessage(THRESHOLD + 1, 'stop'), THRESHOLD + 1, CONTEXT_WINDOW, {
        enabled: true,
        reserveTokens: RESERVE_TOKENS,
      }),
    ).toBe(false)
    expect(
      shouldScheduleProactiveCompaction(assistantMessage(THRESHOLD + 1), THRESHOLD + 1, CONTEXT_WINDOW, {
        enabled: false,
        reserveTokens: RESERVE_TOKENS,
      }),
    ).toBe(false)
  })
})

describe('proactive compaction controller', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir)
        rmSync(dir, { recursive: true, force: true })
    }
  })

  function setup(enabled = true) {
    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-auto-compact-agent-'))
    const cwd = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-auto-compact-cwd-'))

    tempDirs.push(agentDir, cwd)
    const settingsPath = join(agentDir, 'settings.json')

    writeFileSync(settingsPath, `${JSON.stringify({
      compaction: { enabled, reserveTokens: RESERVE_TOKENS },
    })}\n`)

    const { pi, emit } = fakePi()

    const closeWebSocketSessions = vi.fn()
    const controller = new ProactiveCompactionController(agentDir, 'cliproxyapi', closeWebSocketSessions)

    controller.register(pi)

    const model = {
      id: 'gpt-5.6-sol',
      provider: 'cliproxyapi',
      api: 'openai-codex-responses',
      contextWindow: CONTEXT_WINDOW,
    } as Model<Api>

    const sessionId = 'session-compact-1'

    const ctx = fake<ExtensionContext>({
      cwd,
      model,
      sessionManager: {
        getSessionId: () => sessionId,
      },
      isProjectTrusted: () => false,
      getContextUsage: () => ({ tokens: THRESHOLD + 1, contextWindow: CONTEXT_WINDOW, percent: 82.4 }),
    })

    void emit('session_start', {}, ctx)

    const baseResult = {} as ReturnType<CliproxyCodexStreamSimple>
    const baseStream: CliproxyCodexStreamSimple = () => baseResult
    const wrapped = controller.wrapStreamSimple(baseStream)

    return {
      ctx,
      emit,
      model,
      wrapped,
      baseResult,
      settingsPath,
      closeWebSocketSessions,
      sessionId,
      controller,
    }
  }

  it('injects one overflow before the next provider request', async () => {
    const { ctx, emit, model, wrapped, baseResult, closeWebSocketSessions, sessionId } = setup()

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    const proactiveStream = wrapped(model, { messages: [] }, { sessionId })
    const error = await proactiveStream.result()

    expect(error.stopReason).toBe('error')
    expect(error.errorMessage).toBe(`${PROACTIVE_COMPACTION_ERROR_PREFIX} (${THRESHOLD + 1} > ${THRESHOLD})`)
    expect(isContextOverflow(error, CONTEXT_WINDOW)).toBe(true)
    expect(closeWebSocketSessions).toHaveBeenCalledWith(sessionId)
    expect(wrapped(model, { messages: [] }, { sessionId })).toBe(baseResult)
    expect(closeWebSocketSessions).toHaveBeenCalledTimes(1)
  })

  it('closes the reused Codex WebSocket after compaction', async () => {
    const { ctx, emit, model, wrapped, baseResult, closeWebSocketSessions, sessionId } = setup()

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    await emit('session_compact', { reason: 'overflow', willRetry: true }, ctx)
    expect(closeWebSocketSessions).toHaveBeenCalledTimes(1)
    expect(closeWebSocketSessions).toHaveBeenCalledWith(sessionId)
    // Compaction replaces the client context; do not inject another overflow
    // against the still-large server cacheRead from the previous socket.
    expect(wrapped(model, { messages: [] }, { sessionId })).toBe(baseResult)
    expect(closeWebSocketSessions).toHaveBeenCalledTimes(1)
  })

  it('does not close a WebSocket when the session id is missing', async () => {
    const { emit, closeWebSocketSessions } = setup()

    await emit('session_compact', { reason: 'manual' }, fake<ExtensionContext>({
      sessionManager: {
        getSessionId: () => '',
      },
    }))

    expect(closeWebSocketSessions).not.toHaveBeenCalled()
  })

  it('keeps compaction working if WebSocket close throws', async () => {
    const { ctx, emit, sessionId, controller } = setup()

    const closeWebSocketSessions = vi.fn(() => {
      throw new Error('socket already gone')
    })

    controller.setCloseWebSocketSessions(closeWebSocketSessions)
    await expect(emit('session_compact', {}, ctx)).resolves.toBeUndefined()
    expect(closeWebSocketSessions).toHaveBeenCalledWith(sessionId)
  })

  it('does not inject the pending overflow into compaction summarization', async () => {
    const { ctx, emit, model, wrapped, baseResult } = setup()

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    await emit('session_before_compact', {}, ctx)
    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('reloads settings before scheduling', async () => {
    const { ctx, emit, model, wrapped, baseResult, settingsPath } = setup()

    writeFileSync(
      settingsPath,
      `${JSON.stringify({
        compaction: { enabled: false, reserveTokens: RESERVE_TOKENS },
      })}\n`,
    )

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('ignores other providers', async () => {
    const { ctx, emit, model, wrapped, baseResult } = setup()

    const message = {
      ...assistantMessage(THRESHOLD + 1),
      provider: 'other',
    }

    await emit('turn_end', {
      message,
      toolResults: [{}],
    }, ctx)

    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('supports OMP settings managers returned asynchronously', async () => {
    const manager = {
      get(key: string) {
        return key === 'compaction.enabled'
          ? true
          : key === 'compaction.reserveTokens'
            ? RESERVE_TOKENS
            : undefined
      },
      reloadFromDisk: vi.fn(async () => undefined),
    }

    mockSettingsManager(Promise.resolve(manager))

    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-omp-agent-'))
    const cwd = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-omp-cwd-'))

    tempDirs.push(agentDir, cwd)
    const { pi, emit } = fakePi()

    const controller = new ProactiveCompactionController(agentDir, 'cliproxyapi')

    controller.register(pi)

    const model = {
      id: 'gpt-5.6-sol',
      provider: 'cliproxyapi',
      api: 'openai-codex-responses',
      contextWindow: CONTEXT_WINDOW,
    } as Model<Api>

    const ctx = fake<ExtensionContext>({
      cwd,
      model,
      isProjectTrusted: () => false,
      getContextUsage: () => ({ tokens: THRESHOLD + 1, contextWindow: CONTEXT_WINDOW, percent: 82.4 }),
    })

    const baseResult = {} as ReturnType<CliproxyCodexStreamSimple>
    const baseStream: CliproxyCodexStreamSimple = () => baseResult
    const wrapped = controller.wrapStreamSimple(baseStream)

    await emit('session_start', {}, ctx)

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    expect(manager.reloadFromDisk).toHaveBeenCalledOnce()
    const proactiveStream = wrapped(model, { messages: [] })
    const error = await proactiveStream.result()

    expect(error.stopReason).toBe('error')
  })

  it('uses the last valid OMP settings when reload and read fail', async () => {
    let fail = false

    const manager = {
      get(key: string) {
        if (fail)
          throw new Error('settings read failed')
        return key === 'compaction.enabled'
          ? true
          : key === 'compaction.reserveTokens'
            ? RESERVE_TOKENS
            : undefined
      },
      async reloadFromDisk() {
        if (fail)
          throw new Error('settings reload failed')
      },
    }

    mockSettingsManager(Promise.resolve(manager))

    const agentDir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-omp-failure-agent-'))
    const cwd = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-omp-failure-cwd-'))

    tempDirs.push(agentDir, cwd)
    const { pi, emit } = fakePi()

    const controller = new ProactiveCompactionController(agentDir, 'cliproxyapi')

    controller.register(pi)

    const model = {
      id: 'gpt-5.6-sol',
      provider: 'cliproxyapi',
      api: 'openai-codex-responses',
      contextWindow: CONTEXT_WINDOW,
    } as Model<Api>

    const ctx = fake<ExtensionContext>({
      cwd,
      model,
      isProjectTrusted: () => false,
      getContextUsage: () => ({ tokens: THRESHOLD + 1, contextWindow: CONTEXT_WINDOW, percent: 82.4 }),
    })

    const baseStream: CliproxyCodexStreamSimple = () => ({}) as ReturnType<CliproxyCodexStreamSimple>
    const wrapped = controller.wrapStreamSimple(baseStream)

    await emit('session_start', {}, ctx)

    expect(controller.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: RESERVE_TOKENS,
    })

    fail = true

    await expect(
      emit('turn_end', {
        message: assistantMessage(THRESHOLD + 1),
        toolResults: [{}],
      }, ctx),
    ).resolves.toBeUndefined()

    expect(controller.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: RESERVE_TOKENS,
    })

    expect((await wrapped(model, { messages: [] }).result()).stopReason).toBe('error')
  })

  it('does not schedule compaction when settings manager creation fails', async () => {
    vi.spyOn(SettingsManager, 'create').mockImplementation(() => {
      throw new Error('settings unavailable')
    })

    const { ctx, emit, model, wrapped, baseResult } = setup()

    await emit('session_start', {}, ctx)

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('does not schedule compaction when settings manager creation promise rejects', async () => {
    mockSettingsManager(Promise.reject(new Error('rejected')))

    const { ctx, emit, model, wrapped, baseResult } = setup()

    await emit('session_start', {}, ctx)

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('proceeds with compaction when settings manager has neither reload method', async () => {
    const manager = {
      get(key: string) {
        return key === 'compaction.enabled'
          ? true
          : key === 'compaction.reserveTokens'
            ? RESERVE_TOKENS
            : undefined
      },
    }

    mockSettingsManager(manager)

    const { ctx, emit, model, wrapped } = setup()

    await emit('session_start', {}, ctx)

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    const proactiveStream = wrapped(model, { messages: [] })
    const error = await proactiveStream.result()

    expect(error.stopReason).toBe('error')
  })

  it('does not schedule compaction when OMP compaction is disabled', async () => {
    const manager = {
      get(key: string) {
        return key === 'compaction.enabled'
          ? false
          : key === 'compaction.reserveTokens'
            ? RESERVE_TOKENS
            : undefined
      },
    }

    mockSettingsManager(manager)

    const { ctx, emit, model, wrapped, baseResult } = setup()

    await emit('session_start', {}, ctx)

    await emit('turn_end', {
      message: assistantMessage(THRESHOLD + 1),
      toolResults: [{}],
    }, ctx)

    expect(wrapped(model, { messages: [] })).toBe(baseResult)
  })

  it('normalizes invalid compaction reserve tokens in OMP settings', async () => {
    const manager = {
      get(key: string) {
        return key === 'compaction.enabled'
          ? true
          : key === 'compaction.reserveTokens'
            ? -100
            : undefined
      },
    }

    mockSettingsManager(manager)

    const { ctx, emit, controller } = setup()

    await emit('session_start', {}, ctx)

    expect(controller.getCompactionSettings()).toEqual({
      enabled: true,
      reserveTokens: 16384,
    })
  })
})
