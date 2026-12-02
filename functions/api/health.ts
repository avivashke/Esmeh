interface PagesEnv {
  ROOMS?: DurableObjectNamespace
  CF_TURN_KEY_ID?: string
  CF_TURN_API_TOKEN?: string
  METERED_APP_NAME?: string
  METERED_API_KEY?: string
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ env }) => {
  return new Response(
    JSON.stringify({
      ok: true,
      backend: env.ROOMS ? 'cloudflare-do' : 'pages-static',
      hasTurn: Boolean((env.CF_TURN_KEY_ID && env.CF_TURN_API_TOKEN) || (env.METERED_APP_NAME && env.METERED_API_KEY))
    }),
    {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      }
    }
  )
}
