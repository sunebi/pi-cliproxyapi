import type { ExtensionAPI, ExtensionCommandContext } from '@earendil-works/pi-coding-agent'

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadConfigFile, resolvePauseDefault, saveConfigFile } from './config.ts'
import {
  PAUSE_POLL_INTERVAL_MS,
  PauseController,
  pauseController,
  registerPauseCommands,
  waitForPauseToEnd,
} from './pause.ts'

const tempDirs: string[] = []

function tempAgentDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-cliproxyapi-pause-test-'))

  tempDirs.push(dir)

  return dir
}

afterEach(() => {
  pauseController.setEnabled(false)
  vi.useRealTimers()

  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir)
      rmSync(dir, { recursive: true, force: true })
  }
})

describe('pauseController', () => {
  it('excludes paused time from elapsed measurements', () => {
    const controller = new PauseController()

    controller.setEnabled(true, 1000)

    expect(controller.getElapsedMs(0, 0, 1500)).toBe(1000)

    controller.setEnabled(false, 1700)
    expect(controller.getElapsedMs(0, 0, 2000)).toBe(1300)
  })

  it('polls the config file until pause is cleared', async () => {
    vi.useFakeTimers()
    const agentDir = tempAgentDir()
    const controller = new PauseController()

    saveConfigFile(agentDir, { pause: true })

    const waiting = waitForPauseToEnd(agentDir, controller)

    await vi.advanceTimersByTimeAsync(PAUSE_POLL_INTERVAL_MS)
    expect(controller.isEnabled()).toBe(true)

    saveConfigFile(agentDir, { pause: false })
    await vi.advanceTimersByTimeAsync(PAUSE_POLL_INTERVAL_MS)
    await waiting
    expect(controller.isEnabled()).toBe(false)
    expect(resolvePauseDefault(agentDir)).toBe(false)
  })

  it('keeps the current pause state when the config cannot be read', async () => {
    vi.useFakeTimers()
    const agentDir = tempAgentDir()
    const controller = new PauseController(true)

    writeFileSync(join(agentDir, 'cliproxyapi.json'), '{', 'utf8')

    const waiting = waitForPauseToEnd(agentDir, controller)

    await vi.advanceTimersByTimeAsync(PAUSE_POLL_INTERVAL_MS)
    expect(controller.isEnabled()).toBe(true)

    writeFileSync(join(agentDir, 'cliproxyapi.json'), '{"pause":false}\n', 'utf8')
    await vi.advanceTimersByTimeAsync(PAUSE_POLL_INTERVAL_MS)
    await waiting
    expect(controller.isEnabled()).toBe(false)
  })
})

describe('pause commands', () => {
  it('sets and persists pause with /pause and /continue', async () => {
    const agentDir = tempAgentDir()
    const commands = new Map<string, Parameters<ExtensionAPI['registerCommand']>[1]>()
    const notify = vi.fn()

    const pi = {
      registerCommand: vi.fn((name: string, options: Parameters<ExtensionAPI['registerCommand']>[1]) => {
        commands.set(name, options)
      }),
    } as unknown as ExtensionAPI

    const controller = new PauseController()

    registerPauseCommands({ pi, agentDir, pauseMode: controller })

    const ctx = {
      ui: { notify },
    } as unknown as ExtensionCommandContext

    await commands.get('pause')?.handler('', ctx)
    expect(controller.isEnabled()).toBe(true)
    expect(loadConfigFile(agentDir)).toEqual({ pause: true })

    await commands.get('continue')?.handler('', ctx)
    expect(controller.isEnabled()).toBe(false)
    expect(loadConfigFile(agentDir)).toEqual({ pause: false })
    expect(notify).toHaveBeenNthCalledWith(1, 'Requests are paused.', 'info')
    expect(notify).toHaveBeenNthCalledWith(2, 'Requests are continued.', 'info')
  })
})
