import type { RecoverySnapshot } from './types.ts'
import { errorMessage } from '../utils.ts'
import { DEFAULT_AUTO_RECOVERY_DELAY_MS, MAX_AUTO_RECOVERY_DELAY_MS, STALE_CONTEXT_ERROR } from './constants.ts'

export class ModelRefreshCoordinator {
  private generation = 0
  private activeController: AbortController | undefined
  private recoveryTimer: NodeJS.Timeout | undefined
  private recoveryAttempt = 0
  private activeRecovery: RecoverySnapshot | undefined
  private stopped = false

  begin(): { generation: number, signal: AbortSignal } {
    this.clearRecoveryTimer()
    this.activeController?.abort()
    const controller = new AbortController()

    this.activeController = controller
    this.generation += 1

    return { generation: this.generation, signal: controller.signal }
  }

  isCurrent(generation: number): boolean {
    return !this.stopped && this.generation === generation
  }

  scheduleRecovery(
    action: () => Promise<unknown>,
    baseDelayMs = DEFAULT_AUTO_RECOVERY_DELAY_MS,
    maxDelayMs = MAX_AUTO_RECOVERY_DELAY_MS,
  ): void {
    if (this.stopped)
      return

    this.clearRecoveryTimer()
    const delay = Math.min(baseDelayMs * 1.5 ** this.recoveryAttempt, maxDelayMs)

    this.recoveryAttempt += 1
    this.activeRecovery = { action, attempt: this.recoveryAttempt, delayMs: delay }

    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined

      if (this.stopped)
        return

      void action().catch((error) => {
        const message = errorMessage(error)
        if (message.includes(STALE_CONTEXT_ERROR)) {
          this.clearRecovery()
        }
        // Suppressed: logging this into the TUI corrupts the display.
        // The refresh path already reschedules the next attempt.
      })
    }, delay)

    this.recoveryTimer.unref?.()
  }

  snapshotRecovery(): RecoverySnapshot | undefined {
    if (!this.stopped && this.activeRecovery) {
      return { ...this.activeRecovery }
    }
    return undefined
  }

  restoreRecovery(snapshot: RecoverySnapshot): void {
    if (this.stopped || !snapshot)
      return

    this.clearRecoveryTimer()
    this.recoveryAttempt = snapshot.attempt
    this.activeRecovery = snapshot

    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = undefined

      if (this.stopped)
        return

      void snapshot.action().catch((error) => {
        const message = errorMessage(error)
        if (message.includes(STALE_CONTEXT_ERROR)) {
          this.clearRecovery()
        }
        // Suppressed: logging this into the TUI corrupts the display.
        // The refresh path already reschedules the next attempt.
      })
    }, snapshot.delayMs)

    this.recoveryTimer.unref?.()
  }

  clearRecoveryTimer(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer)
      this.recoveryTimer = undefined
    }
  }

  clearRecovery(): void {
    this.clearRecoveryTimer()
    this.recoveryAttempt = 0
    this.activeRecovery = undefined
  }

  stop(): void {
    this.stopped = true
    this.clearRecovery()
    this.activeController?.abort()
    this.activeController = undefined
    this.generation += 1
  }
}
