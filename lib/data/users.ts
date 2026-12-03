import "server-only"
import { redis } from "@/lib/redis"

// Lives apart from `lib/data/kv.ts` because `lib/auth.ts` calls it, and kv.ts imports `getSession` from auth.ts.
export async function storeUser(user: { id: string } & Record<string, unknown>) {
  const userKey = `user:details:${user.id}`
  // KV rejects undefined values, and the auth profile has optional fields.
  const details = Object.fromEntries(Object.entries(user).filter(([, value]) => value !== undefined))

  await redis.hmset(userKey, details)

  await redis.sadd("users:list", user.id)
}
