// Pure native V2 signed-wire canonicalization; no runtime/DB imports.
// Both durable Run and the independent PTY observer must use the same exact bytes.
export const deny = (): never => { throw new Error('super-agent native run creation denied') }
const record = (v: unknown): v is Record<string,unknown> =>
  v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype
export function exact(v: unknown, keys: readonly string[]): v is Record<string,unknown> {
  return record(v) && Reflect.ownKeys(v).length === keys.length && keys.every(k => {
    const d = Object.getOwnPropertyDescriptor(v,k)
    return !!d?.enumerable && 'value' in d
  })
}
export function canonicalRunV2(value: unknown): string {
  let budget = 8192
  function visit(v: unknown, depth: number): string {
    if (depth > 32 || --budget < 0) return deny()
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v)
    if (typeof v === 'number' && Number.isSafeInteger(v) && !Object.is(v,-0)) return String(v)
    if (Array.isArray(v) && Object.getPrototypeOf(v) === Array.prototype &&
        v.length <= budget && Reflect.ownKeys(v).length === v.length + 1) {
      const entries: string[] = []
      for (let i = 0; i < v.length; i++) {
        const d = Object.getOwnPropertyDescriptor(v,String(i))
        if (!d?.enumerable || !('value' in d)) return deny()
        entries.push(visit(d.value,depth + 1))
      }
      return '[' + entries.join(',') + ']'
    }
    if (record(v)) {
      const keys = Object.keys(v).sort()
      if (exact(v,keys)) return '{' + keys.map(k=>JSON.stringify(k)+':'+visit(v[k],depth+1)).join(',') + '}'
    }
    return deny()
  }
  return visit(value,0)
}
