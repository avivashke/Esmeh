# Esmeh — ניטור כלבה מרחוק 🐾

ListItemText PWA for monitoring a dog remotely using an old Android tablet (10/11) as the camera/microphone/speaker unit, and phones (iPhone/Samsung) as viewers with talk-back.

## Architecture

- **Frontend**: Vite + React + TypeScript PWA (installable on tablet & phones).
- **Signaling**: Cloudflare Worker with a Durable Object room (WebRTC offer/answer/ICE relay). The same Worker serves the built static assets.
- **Media**: peer-to-peer WebRTC (no media server). STUN via Google; add TURN if needed.
- **Smart alerts**: client-side audio analysis (Web Audio API) detects loud/bark/whine patterns and notifies connected viewers + browser notifications.

## Roles

- **טאבלט (Device)**: `/device?room=HOME` — captures camera+mic, streams to viewers, plays incoming phone audio on speakers, runs distress detection.
- **טלפון (Viewer)**: `/viewer?room=HOME` — watches the live feed, hears audio, push-to-talk sends phone mic to tablet speakers.

## Local development

```bash
npm install
npm run build
npx wrangler dev --port 8787   # serves dist + signaling DO
# open http://127.0.0.1:8787
```

For hot-reload frontend dev, run `npm run dev` (Vite) in parallel; Vite proxies `/room` to wrangler.

## Deploy to Cloudflare (Pages/Workers)

This project deploys as a single Cloudflare Worker with static assets + Durable Object (equivalent to Pages + Functions, but self-contained):

```bash
npm run build
npx wrangler deploy
```

Then open the returned `*.workers.dev` URL on the tablet and phones.

### Using Cloudflare Pages instead

If you prefer a Pages project connected to the GitHub repo `avivashke/Esmeh`:

1. In Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git → select `avivashke/Esmeh`.
2. Build command: `npm run build`
3. Build output directory: `dist`
4. Add a Durable Object binding named `ROOMS` pointing to the `RoomDO` class (deploy the Worker once first via `wrangler deploy`, or create the DO namespace in the dashboard and bind it).
5. Redeploy.

## Android tablet (10/11) tips

- Use Chrome (not the default WebView browser) for WebRTC/getUserMedia support.
- Open the site over HTTPS (or localhost) — getUserMedia requires a secure context.
- Grant camera + microphone permissions when prompted; keep the screen on (disable sleep) while monitoring.
- Install as PWA (Add to Home Screen) for fullscreen/kiosk-like use.
- For talk-back audio to play, tap the screen once to satisfy autoplay policy.

## Environment variables

- `VITE_SIGNALING_URL` (optional): override signaling base URL. Defaults to same origin (`/room/...`).

## Notes

- WebRTC needs STUN/TURN for NAT traversal across different networks. The default STUN servers are Google's. For reliable cross-network (e.g., cellular), add a TURN server (Cloudflare TURN or Metered) to `ICE_SERVERS` in `src/lib/webrtc.ts`.
- Distress detection is heuristic (volume + frequency). Tune thresholds in `src/lib/audioAnalysis.ts`.
- Push notifications only fire while the tab is open (no backend push). Keep the viewer tab open, or use the in-app alert list.
EOF