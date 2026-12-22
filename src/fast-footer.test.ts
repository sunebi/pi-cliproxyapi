import type { Api, Model } from '@earendil-works/pi-ai'
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import { FooterComponent } from '@earendil-works/pi-coding-agent'

import { describe, expect, it, vi } from 'vitest'

import { FastFooterController, formatFastModelStatus } from './fast-footer.ts'
import { FastModeController } from './fast.ts'
import { PauseController } from './pause.ts'

const model = {
  id: 'gpt-5.4',
  provider: 'cliproxyapi',
} as Model<Api>

describe('fast footer model status', () => {
  it('appends Fast and paused labels at the right side of model status', () => {
    expect(formatFastModelStatus('gpt-5.6-sol', true, 'xhigh', 'fast')).toBe('gpt-5.6-sol • xhigh • fast')

    expect(formatFastModelStatus('gpt-5.6-sol', true, 'xhigh', 'fast', 'paused')).toBe(
      'gpt-5.6-sol • xhigh • fast • paused',
    )

    expect(formatFastModelStatus('gpt-5.6-sol', true, 'xhigh')).toBe('gpt-5.6-sol • xhigh')
  })

  it('refreshes pi\'s built-in footer without replacing it', () => {
    const fastMode = new FastModeController(false)

    fastMode.setSupportedModelIds([model.id])
    const setFooter = vi.fn()
    const setStatus = vi.fn()
    const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>()

    const pi = {
      on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void) => handlers.set(event, handler),
    } as unknown as ExtensionAPI

    const ctx = {
      mode: 'tui',
      model,
      ui: { setFooter, setStatus },
    } as unknown as ExtensionContext

    const footer = new FastFooterController(model.provider, fastMode)

    footer.register(pi)

    handlers.get('session_start')?.({}, ctx)
    footer.refresh(ctx)

    expect(setFooter).not.toHaveBeenCalled()
    expect(setStatus).toHaveBeenCalledWith('cliproxyapi-fast-refresh', undefined)
    handlers.get('session_shutdown')?.({}, ctx)
  })

  it('patches and restores the built-in footer across session reloads', () => {
    const originalRender = FooterComponent.prototype.render

    const displayModel = {
      id: model.id,
      provider: model.provider,
      reasoning: true,
      contextWindow: 372000,
    }

    const stubRender = function stubRender(this: FooterComponent, width: number): string[] {
      const session = (this as unknown as { session: { state: { model: typeof displayModel } } }).session

      if (width < 0)
        throw new Error('render failed')

      return [`${session.state.model.id}|${session.state.model.reasoning}`]
    }

    const fastMode = new FastModeController(false)

    fastMode.setSupportedModelIds([model.id])
    fastMode.setPreference(true)
    const pauseMode = new PauseController(false)
    const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>()

    const pi = {
      on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void) => handlers.set(event, handler),
    } as unknown as ExtensionAPI

    const ctx = {
      mode: 'tui',
      ui: {
        theme: {
          fg: (color: string, text: string) => (color === 'warning'
            ? `<yellow>${text}</yellow>`
            : text),
          getColorMode: () => '256color',
        },
      },
    } as unknown as ExtensionContext

    const footer = new FastFooterController(model.provider, fastMode, () => undefined, pauseMode)
    const component = Object.create(FooterComponent.prototype) as FooterComponent

    Object.defineProperty(component, 'session', {
      value: {
        state: { model: displayModel, thinkingLevel: 'xhigh' },
      },
    })

    try {
      FooterComponent.prototype.render = stubRender
      footer.register(pi)
      handlers.get('session_start')?.({}, ctx)

      expect(component.render(80)).toEqual(['gpt-5.4 • xhigh • <yellow>fast</yellow>|false'])

      expect(displayModel).toEqual({
        id: 'gpt-5.4',
        provider: 'cliproxyapi',
        reasoning: true,
        contextWindow: 372000,
      })

      const orangePaused = '\x1B[38;5;214mpaused\x1B[39m'

      pauseMode.setEnabled(true)
      expect(component.render(80)).toEqual([`gpt-5.4 • xhigh • <yellow>fast</yellow> • ${orangePaused}|false`])
      pauseMode.setEnabled(false)
      fastMode.setPreference('ultrafast')
      expect(component.render(80)).toEqual(['gpt-5.4 • xhigh • <yellow>Ultra Fast</yellow>|false'])
      fastMode.setSupportedModelIds([])
      expect(component.render(80)).toEqual(['gpt-5.4|true'])
      fastMode.setSupportedModelIds([model.id])
      fastMode.setPreference(false)
      expect(component.render(80)).toEqual(['gpt-5.4|true'])

      pauseMode.setEnabled(true)
      expect(component.render(80)).toEqual([`gpt-5.4 • xhigh • ${orangePaused}|false`])
      pauseMode.setEnabled(false)
      fastMode.setPreference(true)
      fastMode.setSupportedModelIds([])
      expect(component.render(80)).toEqual(['gpt-5.4|true'])

      pauseMode.setEnabled(true)
      expect(component.render(80)).toEqual([`gpt-5.4 • xhigh • ${orangePaused}|false`])
      pauseMode.setEnabled(false)
      fastMode.setSupportedModelIds([model.id])

      expect(() => component.render(-1)).toThrow('render failed')
      expect(displayModel.contextWindow).toBe(372000)

      handlers.get('session_shutdown')?.({}, ctx)
      expect(FooterComponent.prototype.render).toBe(stubRender)

      handlers.get('session_start')?.({}, ctx)
      expect(component.render(80)).toEqual(['gpt-5.4 • xhigh • <yellow>fast</yellow>|false'])
    }
    finally {
      handlers.get('session_shutdown')?.({}, ctx)
      FooterComponent.prototype.render = originalRender
    }
  })

  it('uses the compaction threshold for the footer percentage and denominator', () => {
    const originalRender = FooterComponent.prototype.render

    const displayModel = {
      id: model.id,
      provider: model.provider,
      reasoning: true,
      contextWindow: 372000,
    }

    const stubRender = function stubRender(this: FooterComponent): string[] {
      const session = (this as unknown as { session: { state: { model: typeof displayModel } } }).session
      const contextWindow = session.state.model.contextWindow

      return [`${((100000 / contextWindow) * 100).toFixed(1)}%/${Math.round(contextWindow / 1000)}k`]
    }

    const fastMode = new FastModeController(false)

    const footer = new FastFooterController(model.provider, fastMode, () => ({
      enabled: true,
      reserveTokens: 65536,
    }))

    const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => void>()

    const pi = {
      on: (event: string, handler: (event: unknown, ctx: ExtensionContext) => void) => handlers.set(event, handler),
    } as unknown as ExtensionAPI

    const ctx = { mode: 'tui' } as ExtensionContext
    const component = Object.create(FooterComponent.prototype) as FooterComponent

    Object.defineProperty(component, 'session', {
      value: {
        state: { model: displayModel },
      },
    })

    Object.defineProperty(component, 'autoCompactEnabled', { value: true, writable: true })

    try {
      FooterComponent.prototype.render = stubRender
      footer.register(pi)
      handlers.get('session_start')?.({}, ctx)

      expect(component.render(80)).toEqual(['32.6%/306k'])
      expect(displayModel.contextWindow).toBe(372000);

      (component as unknown as { autoCompactEnabled: boolean }).autoCompactEnabled = false
      expect(component.render(80)).toEqual(['26.9%/372k'])
    }
    finally {
      handlers.get('session_shutdown')?.({}, ctx)
      FooterComponent.prototype.render = originalRender
    }
  })
})
