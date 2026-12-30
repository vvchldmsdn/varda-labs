/** Only the mobile beta adapter converts a URL string into this count. */
declare const observationCount: unique symbol
export type BetaRiskWindow = number & {readonly [observationCount]: true}
export function isBetaRiskCount(input: unknown): input is BetaRiskWindow {
  return typeof input === 'number' && Number.isInteger(input) && (input === 21 || (input >= 30 && input <= 252))
}
export function parseBetaRiskWindow(input: unknown): BetaRiskWindow | null {
  if (typeof input !== 'string' || !/^[1-9][0-9]{1,2}$/.test(input)) return null
  const n = Number(input)
  return isBetaRiskCount(n) ? n : null
}
