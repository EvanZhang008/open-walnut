/** A gate for callers that come on their own (mapLimit is for a list): at most `n` bodies run at once, the rest wait in the order they came. */
export function semaphore(n: number): <T>(fn: () => Promise<T>) => Promise<T> {
  let active = 0
  const queue: Array<() => void> = []
  const next = (): void => {
    if (active >= n) return
    const run = queue.shift()
    if (run) run()
  }
  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      queue.push(() => {
        active++
        fn().then(resolve, reject).finally(() => {
          active--
          next()
        })
      })
      next()
    })
}
