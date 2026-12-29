import { handleMcp } from "@/lib/connect/mcp"

export const runtime = "nodejs"
// deploy_contract answers after about 45 seconds. This leaves room for a slow RPC.
export const maxDuration = 90
export const GET = handleMcp
export const POST = handleMcp
