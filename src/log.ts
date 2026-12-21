export function logWarn(message: string): void {
  console.warn(`[pi-cliproxyapi-provider] ${message}`)
}

export function logInfo(message: string): void {
  // eslint-disable-next-line no-console
  console.info(`[pi-cliproxyapi-provider] ${message}`)
}
