// The product has no independently enrolled owner for the upstream campaign.
// Neither a legacy cached on nor a true/unknown worker control value constitutes
// that authority. Keep the gate pure so the writer can enforce it independently
// of the desktop and its cache; complete data reads/writes use their normal fallback.
export function productRolloutCommandEnabled(_requested: unknown): boolean {
  return false
}