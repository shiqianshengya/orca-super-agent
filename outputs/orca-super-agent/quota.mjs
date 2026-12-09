export function isQuotaError(value) {
  return typeof value === 'string' &&
    /RESOURCE_EXHAUSTED|insufficient[_ -]quota|(?:quota|credits?|usage limit).{0,45}(?:exceed|exhaust|reach|deplet|limit|0 remaining)|(?:exceed|exhaust|deplet).{0,25}(?:quota|credits?)|额度不足|额度已用完|额度耗尽|超出.{0,12}配额|配额不足/i.test(value);
}

export function providerFor(worker) {
  return worker?.family || (worker?.agent === 'antigravity' ? 'gemini' : worker?.agent);
}
