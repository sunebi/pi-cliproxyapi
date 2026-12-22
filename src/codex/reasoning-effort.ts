/** Request-level reasoning.effort pinned while configuration_update items carry the level. */
export const MID_CONVO_BASELINE_EFFORT = 'medium'

const ASSISTANT_ITEM_TYPES = new Set([
  'reasoning',
  'message',
  'function_call',
  'custom_tool_call',
  'tool_search_call',
  'web_search_call',
  'programmatic_tool_calling',
])

interface MidConvoModelLike {
  compat?: { supportsMidConvoEffort?: boolean }
  thinkingLevelMap?: Record<string, string | null | undefined>
}

interface WireInputItemLike {
  type?: string
  role?: string
  reasoning?: { effort?: unknown }
}

/**
 * Resolve the effort to carry in configuration_update items, or undefined to
 * keep the classic request-level effort. Mirrors pi-ai openai-responses, plus
 * the Codex adapter's special case: raw efforts of "none" route through the
 * thinkingLevelMap off entry, whose null disables the update entirely.
 */
export function resolveConfigurationUpdateEffort(
  model: MidConvoModelLike,
  options?: { reasoningEffort?: string, reasoningSummary?: string },
): string | undefined {
  if (model.compat?.supportsMidConvoEffort !== true || !options?.reasoningEffort) {
    return undefined
  }

  if (options.reasoningEffort === 'none') {
    const offEffort = model.thinkingLevelMap?.off === undefined
      ? 'none'
      : model.thinkingLevelMap.off
    return offEffort ?? undefined
  }

  return model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort
}

type WireItem = WireInputItemLike | undefined

/**
 * A turn of a single origin pass: it starts at a user message or a block of tool outputs and ends at the
 * next turn start. A tool continuation remembers where its prompt ends (last tool output, trailing metadata
 * included), the exact boundary where its update was transmitted.
 */
interface Turn {
  startIndex: number
  update: WireInputItemLike | undefined
  answered: boolean
  toolContinuation: boolean
  promptEnd: number
}

interface TurnScan {
  turns: Turn[]
  /** Updates recorded before any turn, when history starts mid-conversation, by index. */
  orphans: Map<number, WireInputItemLike>
  /** The last forward update, and whether nothing pertinent follows it. */
  trailing?: { update: WireInputItemLike, last: boolean }
}

/** Updates to place right before the item at an index, and right after it. */
interface Announcements {
  before: Map<number, WireInputItemLike>
  after: Map<number, WireInputItemLike>
}

function effortOf(update: WireItem): string | undefined {
  return typeof update?.reasoning?.effort === 'string'
    ? update.reasoning.effort
    : undefined
}

function isAssistantItem(item: WireItem): boolean {
  if (!item || item.type === undefined || !ASSISTANT_ITEM_TYPES.has(item.type))
    return false

  // Typed user/developer messages are prompts, not assistant output.
  return item.type !== 'message' || item.role === 'assistant' || item.role === undefined
}

function isTurnStart(item: WireItem): boolean {
  return item?.role === 'user' || item?.type === 'function_call_output' || item?.type === 'custom_tool_call_output'
}

function isPertinent(item: WireItem): boolean {
  return isTurnStart(item) || isAssistantItem(item)
}

/** Marks the turn answered, or moves the end of a tool continuation prompt that is not answered yet. */
function trackTurnItem(turn: Turn | undefined, item: WireItem, index: number): void {
  if (!turn)
    return

  if (isAssistantItem(item)) {
    turn.answered = true
    return
  }

  if (turn.toolContinuation && !turn.answered && item?.type !== 'configuration_update')
    turn.promptEnd = index
}

/**
 * Splits the input into turns and sorts every update but the first one. A historical update governs the
 * assistant output that follows it, so its turn keeps the first one. A forward update governs the next
 * turn, and the last one of a run wins.
 */
function scanTurns(items: WireItem[], firstUpdateIndex: number): TurnScan {
  const scan: TurnScan = {
    turns: [],
    orphans: new Map(),
  }

  let previousPertinent: WireItem
  let pendingUpdate: WireInputItemLike | undefined

  for (const [index, item] of items.entries()) {
    if (isTurnStart(item) && !isTurnStart(previousPertinent)) {
      scan.turns.push({
        startIndex: index,
        update: pendingUpdate,
        answered: false,
        toolContinuation: item?.role !== 'user',
        promptEnd: index,
      })
      pendingUpdate = undefined
    }

    if (isPertinent(item))
      previousPertinent = item

    const turn = scan.turns.at(-1)

    trackTurnItem(turn, item, index)

    if (item?.type !== 'configuration_update' || index === firstUpdateIndex)
      continue

    const nextPertinent = items.slice(index + 1).find(entry => isPertinent(entry))

    if (!isAssistantItem(nextPertinent)) {
      pendingUpdate = item
      scan.trailing = { update: item, last: nextPertinent === undefined }
    }
    else if (turn) {
      turn.update ??= item
    }
    else {
      scan.orphans.set(index, item)
    }
  }

  return scan
}

/**
 * One announcement per effort change: before the user message of a turn, or right after the full prompt
 * of a tool continuation, the same boundary the update occupied when first transmitted. Also returns the
 * effort in force after the last turn.
 */
function planAnnouncements(turns: Turn[], startEffort: string): Announcements & { effort: string } {
  const before = new Map<number, WireInputItemLike>()
  const after = new Map<number, WireInputItemLike>()
  let effort = startEffort

  for (const { update, toolContinuation, startIndex, promptEnd } of turns) {
    const turnEffort = effortOf(update)

    if (!update || turnEffort === undefined || turnEffort === effort)
      continue

    if (toolContinuation)
      after.set(promptEnd, update)
    else
      before.set(startIndex, update)

    effort = turnEffort
  }

  return { before, after, effort }
}

/**
 * The last forward update governs the current (unanswered) turn. The converter already attached it to that
 * turn; re-decide it so its announcement is placed before the turn's user message. Returns whether the
 * update has to stay at the end instead.
 */
function placeTrailingUpdate(
  items: WireItem[],
  turns: Turn[],
  before: Map<number, WireInputItemLike>,
  update: WireInputItemLike,
  currentEffort: string,
  baseEffort: string,
): boolean {
  const target = turns.findLast(turn => !turn.answered)
  let effort = currentEffort

  if (target && before.get(target.startIndex) === update) {
    before.delete(target.startIndex)

    // Announcing it advanced the tracked effort; step back to the effort announced by the preceding turns.
    effort = turns
      .slice(0, turns.indexOf(target))
      .map(turn => effortOf(before.get(turn.startIndex)))
      .findLast(announced => announced !== undefined) ?? baseEffort
  }

  if (effortOf(update) === effort)
    return false

  if (target && items[target.startIndex]?.role === 'user') {
    before.set(target.startIndex, update)
    return false
  }

  // Tool-loop continuation or no turn to attach to: keep the update
  // in force from the end instead of rewriting history.
  return true
}

/** The input without its updates, orphans aside, and with the announcements in place. */
function rebuildInput(items: WireItem[], orphans: Map<number, WireInputItemLike>, { before, after }: Announcements): WireItem[] {
  const reshaped: WireItem[] = []

  for (const [index, item] of items.entries()) {
    if (item?.type === 'configuration_update') {
      if (orphans.has(index))
        reshaped.push(item)

      continue
    }

    const announcedBefore = before.get(index)
    const announcedAfter = after.get(index)

    if (announcedBefore)
      reshaped.push(announcedBefore)

    reshaped.push(item)

    if (announcedAfter)
      reshaped.push(announcedAfter)
  }

  return reshaped
}

/**
 * Reshape configuration_update placement to the documented mid-conversation
 * semantics (https://developers.openai.com/api/docs/guides/reasoning#change-reasoning-mid-conversation):
 * the effort in force for the first assistant turn becomes the request-level
 * reasoning.effort (which then never changes), and each later effort change
 * is a single configuration_update item placed immediately before the user
 * message it applies to. The shared converter instead emits one update
 * immediately before the assistant turn it governed, plus a trailing one
 * for the current turn; that layout must be mapped per turn: the update
 * before an assistant turn belongs before the user message that prompted
 * it, and a trailing update is pulled back before the last user message.
 * Only effort changes survive, so adjacent duplicates cannot occur.
 *
 * Bodies without any configuration_update item are returned unchanged.
 */
export function reshapeConfigurationUpdates<T extends Record<string, unknown>>(body: T): T {
  const input = (body as { input?: unknown }).input

  if (!Array.isArray(input))
    return body

  const items = input as WireItem[]
  const firstUpdateIndex = items.findIndex(item => item?.type === 'configuration_update')

  if (firstUpdateIndex === -1)
    return body

  const baseEffort = effortOf(items[firstUpdateIndex]) ?? MID_CONVO_BASELINE_EFFORT
  const { turns, orphans, trailing } = scanTurns(items, firstUpdateIndex)

  // Orphan updates stay at the exact chronological boundary where they were recorded. They seed the tracked
  // effort in order, so later changes compare against the actual wire state.
  const orphanEffort = [
    ...orphans.values(),
  ].map(update => effortOf(update)).findLast(effort => effort !== undefined)

  const announcements = planAnnouncements(turns, orphanEffort ?? baseEffort)

  const trailingAtEnd = trailing?.last === true
    && placeTrailingUpdate(items, turns, announcements.before, trailing.update, announcements.effort, baseEffort)

  const reshaped = rebuildInput(items, orphans, announcements)

  if (trailing && trailingAtEnd)
    reshaped.push(trailing.update)

  const reasoning = (body as { reasoning?: unknown }).reasoning

  const nextReasoning = reasoning && typeof reasoning === 'object'
    ? { ...reasoning, effort: baseEffort }
    : { effort: baseEffort, summary: 'auto' }

  return { ...body, input: reshaped, reasoning: nextReasoning }
}

const MID_CONVO_RESOLVER_SNIPPET = `/** Effort to send in configuration_update items, or undefined to send it as reasoning.effort. */
function cpaGetConfigurationUpdateEffort(model, options) {
    if (model.compat?.supportsMidConvoEffort !== true ||
        !options?.reasoningEffort) {
        return undefined;
    }
    if (options.reasoningEffort === "none") {
        // Mirror the Codex adapter: "none" resolves through the off mapping.
        const offEffort = model.thinkingLevelMap?.off === undefined ? "none" : model.thinkingLevelMap.off;
        return offEffort ?? undefined;
    }
    return model.thinkingLevelMap?.[options.reasoningEffort] ?? options.reasoningEffort;
}
// Documented mid-conversation semantics: the first turn's effort becomes the
// fixed request-level reasoning.effort; later changes ride as configuration_update
// items placed immediately before the user message they apply to. The shared
// converter emits one update right before the assistant turn it governed plus
// a trailing one for the current turn, so map each update back to the start
// of its prompt chain (user message or preceding tool outputs), pull a
// trailing update back before the last user message, and drop repeats.
const CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT = ${JSON.stringify(MID_CONVO_BASELINE_EFFORT)};
function cpaReshapeConfigurationUpdates(input) {
    if (!Array.isArray(input)) {
        return { input, firstEffort: undefined };
    }
    const firstUpdate = input.find((item) => item?.type === "configuration_update");
    if (!firstUpdate) {
        return { input, firstEffort: undefined };
    }
    const firstEffort = typeof firstUpdate.reasoning?.effort === "string" ? firstUpdate.reasoning.effort : undefined;
    const ASSISTANT_ITEM_TYPES = new Set(["reasoning", "message", "function_call", "custom_tool_call", "tool_search_call", "web_search_call", "programmatic_tool_calling"]);
    const isAssistantItem = (item) => {
        if (!item || item.type === undefined || !ASSISTANT_ITEM_TYPES.has(item.type)) {
            return false;
        }
        return item.type !== "message" || item.role === "assistant" || item.role === undefined;
    };
    const isTurnStart = (item) => item?.role === "user" || item?.type === "function_call_output" || item?.type === "custom_tool_call_output";
    const isPertinent = (item) => isTurnStart(item) || isAssistantItem(item);
    const effortOf = (update) => typeof update.reasoning?.effort === "string" ? update.reasoning.effort : undefined;
    const turns = [];
    let seenFirstUpdate = false;
    let pendingForwardUpdate;
    let trailingForwardUpdate;
    let trailingForwardIsTrailing = false;
    const orphanUpdates = [];
    for (let index = 0; index < input.length; index++) {
        const item = input[index];
        const previousPertinent = [...input.slice(0, index)].reverse().find((entry) => isPertinent(entry));
        if (isTurnStart(item) && !(previousPertinent && isTurnStart(previousPertinent))) {
            turns.push({ startIndex: index, update: pendingForwardUpdate, answered: false, toolContinuation: item?.role !== "user", lastToolOutputIndex: -1, promptBoundaryIndex: -1 });
            pendingForwardUpdate = undefined;
        }
        const currentTurn = turns[turns.length - 1];
        if (currentTurn) {
            if (isAssistantItem(item)) {
                currentTurn.answered = true;
            }
            else if (currentTurn.toolContinuation && !currentTurn.answered && item?.type !== "configuration_update") {
                if (isTurnStart(item)) {
                    currentTurn.lastToolOutputIndex = index;
                }
                currentTurn.promptBoundaryIndex = index;
            }
        }
        if (item?.type !== "configuration_update") {
            continue;
        }
        if (!seenFirstUpdate) {
            seenFirstUpdate = true;
            continue;
        }
        let nextPertinent;
        for (let scan = index + 1; scan < input.length; scan++) {
            if (isPertinent(input[scan])) {
                nextPertinent = input[scan];
                break;
            }
        }
        if (nextPertinent && isAssistantItem(nextPertinent)) {
            if (currentTurn) {
                currentTurn.update ??= item;
            }
            else {
                orphanUpdates.push({ update: item, anchorIndex: index });
            }
        }
        else {
            pendingForwardUpdate = item;
            trailingForwardUpdate = item;
            trailingForwardIsTrailing = input.slice(index + 1).every((entry) => !isPertinent(entry));
        }
    }
    let trackedEffort = firstEffort ?? CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT;
    const orphanByAnchorIndex = new Map();
    for (const orphan of orphanUpdates) {
        const orphanEffort = effortOf(orphan.update);
        if (orphanEffort !== undefined) {
            trackedEffort = orphanEffort;
        }
        orphanByAnchorIndex.set(orphan.anchorIndex, orphan.update);
    }
    const announcementByIndex = new Map();
    const announcementAfterIndex = new Map();
    let currentEffort = trackedEffort;
    for (const turn of turns) {
        const effort = turn.update ? effortOf(turn.update) : undefined;
        if (effort !== undefined && effort !== currentEffort) {
            if (turn.toolContinuation) {
                const boundaryIndex = turn.promptBoundaryIndex !== -1 ? turn.promptBoundaryIndex : turn.lastToolOutputIndex !== -1 ? turn.lastToolOutputIndex : turn.startIndex;
                announcementAfterIndex.set(boundaryIndex, turn.update);
            }
            else {
                announcementByIndex.set(turn.startIndex, turn.update);
            }
            currentEffort = effort;
        }
    }
    const trailingTarget = [...turns].reverse().find((turn) => !turn.answered);
    let trailingAtEnd = false;
    if (trailingForwardUpdate && trailingForwardIsTrailing) {
        if (trailingTarget && announcementByIndex.get(trailingTarget.startIndex) === trailingForwardUpdate) {
            announcementByIndex.delete(trailingTarget.startIndex);
            let effortBefore = firstEffort ?? CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT;
            for (const turn of turns) {
                if (turn === trailingTarget) {
                    break;
                }
                const announced = announcementByIndex.get(turn.startIndex);
                const announcedEffort = announced ? effortOf(announced) : undefined;
                if (announcedEffort !== undefined) {
                    effortBefore = announcedEffort;
                }
            }
            currentEffort = effortBefore;
        }
        const effort = effortOf(trailingForwardUpdate);
        if (effort === undefined || effort !== currentEffort) {
            if (trailingTarget && input[trailingTarget.startIndex]?.role === "user") {
                announcementByIndex.set(trailingTarget.startIndex, trailingForwardUpdate);
            }
            else {
                trailingAtEnd = true;
            }
        }
    }
    const reshaped = [];
    for (let index = 0; index < input.length; index++) {
        const item = input[index];
        if (item?.type === "configuration_update") {
            const orphan = orphanByAnchorIndex.get(index);
            if (orphan) {
                reshaped.push(orphan);
            }
            continue;
        }
        const announced = announcementByIndex.get(index);
        if (announced) {
            reshaped.push(announced);
        }
        reshaped.push(item);
        const announcedAfter = announcementAfterIndex.get(index);
        if (announcedAfter) {
            reshaped.push(announcedAfter);
        }
    }
    if (trailingAtEnd && trailingForwardUpdate) {
        reshaped.push(trailingForwardUpdate);
    }
    return { input: reshaped, firstEffort };
}`

/**
 * Whether the installed openai-responses-shared converter honors the
 * configurationUpdateEffort option (pi >=1.3.0). Older hosts ignore the
 * unknown option, so the mid-convo machinery must stay disabled there.
 */
export function sharedSupportsConfigurationUpdate(sharedSource: string): boolean {
  return (
    sharedSource.includes('type: "configuration_update"')
    && sharedSource.includes('options?.configurationUpdateEffort')
  )
}

/**
 * Whether a Codex adapter source already wires configuration_update support
 * natively. Uses the upstream resolver's exact wiring so stray mentions in
 * comments or identifiers do not count.
 */
export function hasNativeMidConvoEffort(source: string): boolean {
  return (
    source.includes('function getConfigurationUpdateEffort(')
    && source.includes('const configurationUpdateEffort = getConfigurationUpdateEffort(')
  )
}

/**
 * Port pi 1.3.0 cache-preserving thinking level changes to the Codex adapter.
 *
 * Mirrors pi-ai openai-responses: when the model declares
 * compat.supportsMidConvoEffort, the real level travels as configuration_update
 * input items (replayed from providerThinkingLevel recorded on each reply),
 * so switching levels mid-session keeps the prompt prefix and the prompt
 * cache intact. On top of the converter layout, the built message list is
 * reshaped to the documented placement: the first turn's effort becomes the
 * fixed request-level reasoning.effort, and each later change sits right
 * before the user message it applies to.
 * The conversion itself is delegated to the shared openai-responses-shared
 * module via its configurationUpdateEffort option; callers only apply this
 * patch when that module supports it. The WebSocket response replay is left
 * untouched on purpose: the previous full request already ends with the
 * trailing configuration_update, so stored response items must not repeat it.
 */
export function patchMidConvoEffort(source: string): string {
  const ANCHORS: Array<[string, string, string]> = [
    [
      'request build',
      'let body = buildRequestBody(model, normalizedContext, options, codexSessionId, grammarToolInputProperties);',
      'let body = buildRequestBody(model, normalizedContext, options, codexSessionId, grammarToolInputProperties, cpaConfigurationUpdateEffort);',
    ],
    [
      'buildRequestBody signature',
      'model.compat?.supportsOpenAIGrammarTools ?? false)) {',
      'model.compat?.supportsOpenAIGrammarTools ?? false), cpaConfigurationUpdateEffort) {',
    ],
    [
      'message conversion',
      '        toolOptions: { strict: null, supportsStrictMode, supportsOpenAIGrammarTools },\n    });',
      '        toolOptions: { strict: null, supportsStrictMode, supportsOpenAIGrammarTools },\n        configurationUpdateEffort: cpaConfigurationUpdateEffort,\n    });',
    ],
    [
      'body input field',
      '        input: messages,',
      '        input: cpaReshapeConfigurationUpdates(messages).input,',
    ],
    [
      'reasoning block',
      `        if (effort !== null) {\n            body.reasoning = {\n                effort,`,
      `        if (effort !== null) {\n            body.reasoning = {\n                effort: cpaConfigurationUpdateEffort === undefined ? effort : (cpaReshapeConfigurationUpdates(messages).firstEffort ?? CPA_CONFIGURATION_UPDATE_REQUEST_EFFORT),`,
    ],
  ]

  for (const [name, anchor] of ANCHORS) {
    if (!source.includes(anchor)) {
      throw new Error(`openai-codex-responses source no longer supports the mid-convo effort patch (${name})`)
    }
  }

  let src = `${source}\n${MID_CONVO_RESOLVER_SNIPPET}\n`
  // The output construction sits right after the stream's single async IIFE
  // opener; anchor the providerThinkingLevel injection on that block instead
  // of guessing the exact indentation of the role line.
  const iifeIndex = src.indexOf('    (async () => {')

  const roleIndex = iifeIndex === -1
    ? -1
    : src.indexOf('role: "assistant"', iifeIndex)

  const roleLineEnd = roleIndex === -1
    ? -1
    : src.indexOf('\n', roleIndex)

  if (iifeIndex === -1 || roleIndex === -1 || roleLineEnd === -1) {
    throw new Error('openai-codex-responses source no longer supports the mid-convo effort patch (output role)')
  }

  src
    = `${src.slice(0, iifeIndex)
    }    const cpaConfigurationUpdateEffort = cpaGetConfigurationUpdateEffort(model, options);\n${
      src.slice(iifeIndex, roleLineEnd)
    }\n            ...(cpaConfigurationUpdateEffort === undefined ? {} : { providerThinkingLevel: cpaConfigurationUpdateEffort }),${
      src.slice(roleLineEnd)}`

  for (const [, anchor, replacement] of ANCHORS) {
    src = src.replace(anchor, replacement)
  }

  return src
}
