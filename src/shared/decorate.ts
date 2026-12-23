/** Decorate only this mounted service and leave later decorators intact on disposal. */
export function decorate<T extends object, K extends keyof T>(target: T, key: K, method: T[K]) {
  const previous = Object.getOwnPropertyDescriptor(target, key)
  Object.defineProperty(target, key, { value: method, writable: true, configurable: true })
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== method) return
    if (previous) Object.defineProperty(target, key, previous)
    else Reflect.deleteProperty(target, key)
  }
}
