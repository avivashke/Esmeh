interface PagesEnv {
  ROOMS?: DurableObjectNamespace
}

export const onRequest: PagesFunction<PagesEnv> = async ({ request, env, params }) => {
  if (!env.ROOMS) {
    return new Response(
      JSON.stringify({
        ok: false,
        fallback: 'mqtt',
        message: 'No Durable Object binding attached; client will use zero-config encrypted relay.'
      }),
      {
        status: 501,
        headers: { 'content-type': 'application/json; charset=utf-8' }
      }
    )
  }
  const room = String(params.room || 'home')
  const id = env.ROOMS.idFromName(room)
  const stub = env.ROOMS.get(id)
  return stub.fetch(request)
}
