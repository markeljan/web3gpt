import type { Address, EstimateContractGasParameters, Hex, PublicClient } from "viem"

// Every transaction this app asks a wallet to send to the W3GPT Agent Hub carries its own
// gas limit. Left to choose, a wallet can get it badly wrong: on Metis Andromeda one sent
// `registerAgent` with a limit of 38,597 where the call needs about 318,000, and the
// transaction ran out of gas inside the Identity Registry. So the limit is asked of the
// chain, through this app's own connection to it and not through the wallet's.

/**
 * Headroom over the chain's estimate, in percent. The estimate is the least gas the call
 * succeeds with right now; what it needs when it is mined can be a little more. The wallet
 * pays for the gas that is used, not for the limit.
 */
export const GAS_HEADROOM_PERCENT = 25n

export const withGasHeadroom = (estimate: bigint): bigint => estimate + (estimate * GAS_HEADROOM_PERCENT) / 100n

/**
 * Anything that can ask a chain what a transaction needs: a public client, or a wallet
 * client with public actions.
 */
export type GasEstimator = Pick<PublicClient, "estimateContractGas" | "estimateGas">

/**
 * The gas limit to send a contract call with. Throws what the chain answers when the call
 * would revert, so a transaction that cannot succeed is never put before the wallet.
 */
export const contractGasLimit = async (estimator: GasEstimator, call: EstimateContractGasParameters): Promise<bigint> =>
  withGasHeadroom(await estimator.estimateContractGas(call))

/**
 * The gas limit for an ordinary contract creation, or undefined when the chain gives no
 * estimate. A plain deployment worked with the wallet's own limit before this existed, so
 * a failed estimate leaves the choice to the wallet and never stops the deployment.
 */
export const deploymentGasLimit = (
  estimator: GasEstimator,
  { account, data }: { account: Address; data: Hex }
): Promise<bigint | undefined> => estimator.estimateGas({ account, data }).then(withGasHeadroom, () => undefined)
