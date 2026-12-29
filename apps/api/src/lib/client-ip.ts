/**
 * Who the client is, when someone else's proxy is speaking for them.
 *
 * `X-Forwarded-For` is a list that each proxy APPENDS to, so the leftmost entry is whatever
 * the original caller sent, which is to say whatever they made up. Anything keyed on that
 * value is not a limit: a caller who varies one header gets a fresh bucket per request and
 * the limiter stops existing.
 *
 * The real client address is the entry our own trusted layer appended, counted from the
 * RIGHT. http.ts has worked this way and said so in a comment since it was written. The ASP
 * gateway, a separate express server, had `app.set('trust proxy', true)`, which tells
 * express to trust every hop and hand back the leftmost entry. Measured, with
 * `X-Forwarded-For: 9.9.9.9, 203.0.113.7`:
 *
 *   trust proxy = true -> req.ip 9.9.9.9      (the caller's own invention)
 *   trust proxy = 1    -> req.ip 203.0.113.7  (what our proxy saw)
 *
 * That server keys its free preview limit on req.ip, so the difference is the limit.
 *
 * This module exists so the two servers cannot answer this question differently again.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

/**
 * Trusted reverse proxies in front of us.
 *
 * This said "Render and Vercel each terminate as one hop" and defaulted to 1. Render
 * appends TWO, which was measured from the running service rather than assumed: with no
 * X-Forwarded-For from the client the app sees 2 entries, sending 1 makes it 3, sending 2
 * makes it 4. So the rule picked index `len - 1`, which is Render's own inner hop, and that
 * address rotates across their fleet. Every few requests landed on a different edge node,
 * got a different key, and started a fresh bucket. Both rate limiters were therefore inert
 * in production while passing locally, on every endpoint, since the day they were written.
 *
 * The default is 2 because that is where this code actually runs. A host with a single
 * proxy in front must set TRUSTED_PROXY_COUNT=1; getting that wrong now costs availability
 * rather than security, see the fallback in clientIpFromXff.
 */
export const TRUSTED_PROXY_COUNT = Math.max(1, Number(process.env.TRUSTED_PROXY_COUNT ?? 2))

/**
 * The header our own site puts on what it forwards here, and the secret it must carry.
 *
 * A visitor of a-identity.xyz reaches this process through Vercel, so the address our host saw is
 * one of a few Vercel egress addresses, and every visitor of the site shared their rate buckets:
 * past 20 sign-in calls a minute, everyone else got a 429. Vercel writes the visitor's own
 * address one entry to the left. Anyone can call this host directly and write that entry
 * themselves, so it is only read when the request proves it came through our site: vercel.json
 * sets this header from the EDGE_SECRET of the Vercel project, over whatever the visitor sent.
 *
 * With no secret here, or a header that does not match, nothing changes: the address our host
 * saw is the key. So the two sides can be set up in either order. Vercel sends the literal text
 * `$EDGE_SECRET` while its variable is unset, which the length check keeps from ever matching.
 */
export const EDGE_HEADER = 'x-a-identity-edge'
export const EDGE_SECRET_MIN = 32

const configuredSecret = process.env.EDGE_SECRET?.trim() ?? ''
if (configuredSecret && configuredSecret.length < EDGE_SECRET_MIN) {
  console.warn(`[client-ip] EDGE_SECRET is shorter than ${EDGE_SECRET_MIN} characters and is ignored: visitors of the site share rate limits.`)
}

/** Whether a request came through our own site, shown by the shared secret. */
export function cameThroughSite(header: string | string[] | undefined, secret: string = configuredSecret): boolean {
  if (secret.length < EDGE_SECRET_MIN || typeof header !== 'string') return false
  const digest = (v: string) => createHash('sha256').update(v).digest()
  return timingSafeEqual(digest(header), digest(secret))
}

type Asked = Pick<IncomingMessage, 'headers'> & { socket: Pick<IncomingMessage['socket'], 'remoteAddress'> }

/** Who is asking: the one rule both servers key their limits on. */
export function clientIpOf(req: Asked, secret?: string): string {
  const xff = req.headers['x-forwarded-for']
  const hops = cameThroughSite(req.headers[EDGE_HEADER], secret) ? TRUSTED_PROXY_COUNT + 1 : TRUSTED_PROXY_COUNT
  return clientIpFromXff(xff, req.socket.remoteAddress, hops)
}

/** The client address from an XFF list, counted from the trusted end. */
export function clientIpFromXff(xff: string | string[] | undefined, socketAddress?: string, hops: number = TRUSTED_PROXY_COUNT): string {
  const raw = Array.isArray(xff) ? xff.join(',') : xff
  if (typeof raw === 'string' && raw.length > 0) {
    const parts = raw.split(',').map((s) => s.trim()).filter(Boolean)
    const idx = parts.length - hops
    // A list SHORTER than the configured proxy depth used to clamp to index 0, and index 0
    // is the entry the CALLER wrote. So a wrong proxy count did not just misidentify the
    // client, it handed the key to whoever was asking, which is the precise failure this
    // module exists to prevent. Fewer hops than configured is a misconfiguration, and the
    // safe answer to a misconfiguration is the socket: one shared bucket over-limits and is
    // loud, where a spoofable key is silent and unlimited.
    if (idx >= 0 && parts[idx]) return parts[idx]
    return socketAddress || 'unknown'
  }
  return socketAddress || 'unknown'
}

/**
 * What this process computed as the caller's key, in a form that is safe to serve.
 *
 * Both rate limiters are keyed on the client address and NEITHER fires in production, on
 * two different derivation algorithms, while both fire locally. That means the key varies
 * per request, and the only thing that can tell us why is the server: the X-Forwarded-For
 * a request actually carries at the app is not visible from outside.
 *
 * So this reports the SHAPE rather than the contents: how many entries the header had,
 * which index the rule picked, and a short fingerprint of the value. A fingerprint that
 * changes between two requests from the same client IS the bug, and a stable one rules the
 * key out and points at something else. Nothing here reveals an address: the caller's own
 * is already theirs, and the proxy hops stay behind a one-way hash.
 */
export function clientIpDiagnostic(req: Asked): {
  entries: number
  chosenIndex: number
  source: 'xff' | 'socket' | 'none'
  fingerprint: string
  trustedProxyCount: number
  throughSite: boolean
} {
  const xff = req.headers['x-forwarded-for']
  const raw = Array.isArray(xff) ? xff.join(',') : xff
  const parts = typeof raw === 'string' && raw.length > 0
    ? raw.split(',').map((s) => s.trim()).filter(Boolean)
    : []
  const throughSite = cameThroughSite(req.headers[EDGE_HEADER])
  const chosenIndex = parts.length ? Math.max(0, parts.length - TRUSTED_PROXY_COUNT - (throughSite ? 1 : 0)) : -1
  return {
    entries: parts.length,
    chosenIndex,
    source: parts.length ? 'xff' : req.socket.remoteAddress ? 'socket' : 'none',
    fingerprint: createHash('sha256').update(clientIpOf(req)).digest('hex').slice(0, 12),
    trustedProxyCount: TRUSTED_PROXY_COUNT,
    throughSite,
  }
}
