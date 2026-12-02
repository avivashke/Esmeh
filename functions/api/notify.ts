export const onRequestPost: PagesFunction = async ({ request }) => {
  try {
    const body = (await request.json()) as {
      ntfyTopic?: string
      title?: string
      message?: string
      priority?: string
      tags?: string
    }
    const topic = (body.ntfyTopic || '').trim().replace(/[^a-zA-Z0-9_-]/g, '')
    if (!topic) {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid ntfy topic' }), {
        status: 400,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      })
    }
    const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
      method: 'POST',
      headers: {
        Title: (body.title || 'Esmeh Alert').slice(0, 120),
        Priority: body.priority || 'high',
        Tags: body.tags || 'dog,warning'
      },
      body: (body.message || 'זוהתה פעילות אצל הכלבה').slice(0, 500)
    })
    return new Response(JSON.stringify({ ok: res.ok, status: res.status }), {
      headers: { 'content-type': 'application/json; charset=utf-8' }
    })
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    })
  }
}
