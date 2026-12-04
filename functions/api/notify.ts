const VALID_NTFY_TOPIC_RE = /^esmeh-[a-zA-Z0-9_-]{8,64}$/
const rateMap = new Map<string, { count: number; resetAt: number }>()

export const onRequestPost: PagesFunction = async ({ request }) => {
  const origin = request.headers.get('Origin')
  if (origin && origin !== new URL(request.url).origin) {
    return new Response(JSON.stringify({ ok: false, error: 'Forbidden origin' }), {
      status: 403,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    })
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'local'
  const now = Date.now()
  const entry = rateMap.get(ip)
  if (!entry || entry.resetAt <= now) {
    rateMap.set(ip, { count: 1, resetAt: now + 60_000 })
  } else if (++entry.count > 12) {
    return new Response(JSON.stringify({ ok: false, error: 'Rate limit exceeded' }), {
      status: 429,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    })
  }

  try {
    const body = (await request.json()) as {
      ntfyTopic?: string
      title?: string
      message?: string
      priority?: string
      tags?: string
    }
    const topic = (body.ntfyTopic || '').trim()
    if (!VALID_NTFY_TOPIC_RE.test(topic)) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid ntfy topic' }), {
        status: 400,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      })
    }
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: (body.title || 'Esmeh Alert').slice(0, 120),
        Priority: ['min', 'low', 'default', 'high', 'urgent'].includes(body.priority || '') ? (body.priority as string) : 'high',
        Tags: String(body.tags || 'dog,warning').slice(0, 64)
      },
      body: (body.message || 'זוהתה פעילות אצל הכלבה').slice(0, 500)
    })
    return new Response(JSON.stringify({ ok: res.ok, status: res.status }), {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
    })
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Notification relay failed' }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    })
  }
}
