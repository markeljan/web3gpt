/**
 * Rejects with `message` if `promise` hasn't settled within `ms`. For SDK calls
 * that take no abort signal; the underlying work is not cancelled, but the
 * caller stops waiting for it.
 */
export const withTimeout = <T>(promise: PromiseLike<T>, ms: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer))
}
