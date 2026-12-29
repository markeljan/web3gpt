/** Waits. In a module of its own, so tests can replace it and don't have to wait. */
export const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })
