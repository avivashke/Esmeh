interface PagesEnv {
  CF_TURN_KEY_ID?: string
  CF_TURN_API_TOKEN?: string
  METERED_APP_NAME?: string
  METERED_API_KEY?: string
}

interface IceServer {
  urls: string | string[]
  username?: string
  credential?: string
}

const DEFAULT_STUN: IceServer[] = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
]

const rateMap = new Map<string, { count: number; resetAt: number }>()

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) {
    return new Response(JSON.stringify({ error: 'Forbidden origin' }), {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    })
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'local'
  const now = Date.now()
  const entry = rateMap.get(ip)
  if (!entry || entry.resetAt <= now) {
    rateMap.set(ip, { count: 1, resetAt: now + 60_000 })
  } else if (++entry.count > 15) {
    return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
      status: 429,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    })
  }

  const iceServers: IceServer[] = [...DEFAULT_STUN]
  let hasTurn = false

  if (env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) {
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.CF_TURN_KEY_ID)}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.CF_TURN_API_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ ttl: 3600 })
        }
      )
      if (res.ok) {
        const body = (await res.json()) as { iceServers?: IceServer | IceServer[] }
        const list = Array.isArray(body.iceServers)
          ? body.iceServers
          : body.iceServers
            ? [body.iceServers]
            : []
        if (list.length > 0) {
          const cleaned = list.map((s) => ({
            ...s,
            urls: Array.isArray(s.urls) ? s.urls.filter((u) => !u.includes(':53')) : s.urls
          }))
          iceServers.unshift(...cleaned)
          hasTurn = true
        }
      }
    } catch {
      // fallback to STUN
    }
  } else if (env.METERED_APP_NAME && env.METERED_API_KEY) {
    try {
      const res = await fetch(
        `https://${encodeURIComponent(env.METERED_APP_NAME)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(env.METERED_API_KEY)}`
      )
      if (res.ok) {
        const list = (await res.json()) as IceServer[]
        if (Array.isArray(list) && list.length > 0) {
          iceServers.unshift(...list)
          hasTurn = true
        }
      }
    } catch {
      // fallback to STUN
    }
  }

  return new Response(JSON.stringify({ iceServers, hasTurn }), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }
  })
}
