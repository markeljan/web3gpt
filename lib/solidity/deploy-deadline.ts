// A server-wallet deployment must never be cut off after its transaction is
// sent: the contract would exist and be paid for, but nothing would record it.
// So the time limit is enforced only before sending. A chat turn computes a
// send-by time that leaves this much room for everything after the send.

/** Receipt wait (45s), IPFS upload (30s) and the Redis records, with margin. */
export const POST_SEND_BUDGET_MS = 90_000

export class DeployDeadlineError extends Error {}

/** Throws if `sendBy` (epoch ms) has passed. Call it just before sending the transaction. */
export const assertTimeToSend = (sendBy: number | undefined, now = Date.now()) => {
  if (sendBy !== undefined && now > sendBy) {
    throw new DeployDeadlineError(
      "This turn ran out of time before the deployment transaction was sent, so nothing was deployed. Try again."
    )
  }
}

/** A signal that aborts at `sendBy`, for the work that comes before sending (fetching imports). */
export const signalUntil = (sendBy: number | undefined, now = Date.now()): AbortSignal | undefined =>
  sendBy === undefined ? undefined : AbortSignal.timeout(Math.max(0, sendBy - now))
