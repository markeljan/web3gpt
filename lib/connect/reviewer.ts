import "server-only"
import { createHmac, timingSafeEqual } from "node:crypto"
import { DAY, limit, random } from "@/lib/connect/storage"

// People who review W3GPT for a plugin directory need a name and a password that work at
// once. GitHub can't give them that, because it emails a code when an account signs in on
// a new device. They share this test account instead. It exists only on the consent page
// and only while its password is set, and the rest of the site doesn't know it.
export const reviewerName = "reviewer"
const prefix = "reviewer:"
const strong = /^[\w-]{32,128}$/u

// Keyed, so that the account's ID says nothing about the password.
const idFor = (password: string) =>
  prefix +
  createHmac("sha256", process.env.W3GPT_CONNECT_SECRET ?? "")
    .update(password)
    .digest("hex")

function currentId() {
  // A pasted password often brings a line break along.
  const password = process.env.W3GPT_CONNECT_REVIEWER_PASSWORD?.trim()
  return password && strong.test(password) ? idFor(password) : null
}
export const reviewerEnabled = () => currentId() !== null

/** The owner of a new test connection, or null when the name or the password is wrong. */
export async function signInReviewer(name: string, password: string) {
  const id = currentId()
  const right = id !== null && timingSafeEqual(Buffer.from(idFor(password.trim())), Buffer.from(id))
  if (!right || name.trim().toLowerCase() !== reviewerName) {
    return null
  }
  // Each connection counts as a person of its own, so reviewers don't use up each other's
  // limits. This one bounds what anyone could do with a leaked password.
  await limit("reviewer", "sign-in", 60, DAY)
  return `${id}:${random()}`
}

/** False for a test connection whose password was changed or removed since. */
export function ownerExists(owner: string) {
  const id = currentId()
  return !owner.startsWith(prefix) || (id !== null && owner.startsWith(`${id}:`))
}
