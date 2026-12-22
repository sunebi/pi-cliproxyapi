import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'

import { vi } from 'vitest'

/** Every member optional, down to what functions return, for fakes that fill only what the code reads. */
type DeepPartial<T> = T extends (...args: infer A) => infer R
  ? (...args: A) => DeepPartial<R>
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T

type Handler = (...args: any[]) => unknown
type Command = Parameters<ExtensionAPI['registerCommand']>[1]

/** A stand-in for a pi object with only the given members, which are checked against the real type. */
export function fake<T>(members: DeepPartial<T>): T {
  return members as T
}

/** A pi that records event handlers and commands. `members` adds or replaces methods. */
export function fakePi(members: DeepPartial<ExtensionAPI> = {}) {
  const handlers = new Map<string, Handler[]>()
  const commands = new Map<string, Command>()

  const on = (event: string, handler: Handler): void => {
    handlers.set(event, [
      ...(handlers.get(event) ?? []),
      handler,
    ])
  }

  const pi = fake<ExtensionAPI>({
    // One function cannot satisfy the dozens of `on` overloads.
    on: on as ExtensionAPI['on'],
    registerCommand: vi.fn((name: string, command: Command) => {
      commands.set(name, command)
    }),
    ...members,
  })

  /** Runs the handlers of an event in the order pi would, one after another. */
  const emit = async (event: string, ...args: [payload?: unknown, ctx?: ExtensionContext]): Promise<void> => {
    for (const handler of handlers.get(event) ?? [])
      await handler(...args)
  }

  return { pi, handlers, commands, emit }
}
