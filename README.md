# Esmeh — Remote Pet Monitor PWA

[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18-61DAFB?style=flat-square&logo=react&logoColor=black)](https://react.dev/)
[![WebRTC](https://img.shields.io/badge/WebRTC-P2P%20Streaming-333333?style=flat-square&logo=webrtc&logoColor=white)](https://webrtc.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Durable%20Objects-F38020?style=flat-square&logo=cloudflare&logoColor=white)](https://developers.cloudflare.com/durable-objects/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](./LICENSE)

An installable **Progressive Web App (PWA)** that turns a spare Android tablet into a live WebRTC pet camera and smart audio monitor, paired with mobile viewer phones (iOS / Android) featuring low-latency two-way talk-back and adaptive distress detection.

---

## Key Features

- **Live Peer-to-Peer Video & Audio (WebRTC):** Streams video and audio directly from a home tablet (Android 10/11+) to mobile viewers with optional Cloudflare Realtime TURN / Metered TURN relay support for strict cellular CGNAT networks.
- **Low-Latency Two-Way Talk-Back:** Push-to-talk or continuous voice streaming from phone microphone to tablet speaker, including software gain boost for older tablet speakers and automatic alert suppression while talking.
- **Adaptive Spectral Distress Detection:** Real-time audio analysis detects repeated barking, whining/crying, sustained vocalizations, and unusual noise spikes — capturing a snapshot at the moment of detection and dispatching background mobile push notifications via `ntfy.sh`.
- **One-Scan QR Pairing & End-to-End Encrypted Signaling:** Scan a QR code on the tablet to pair phones automatically; signaling payloads are protected with `AES-256-GCM` encryption and coordinated through a stateful **Cloudflare Durable Object (`RoomDO`)**.
- **Remote Camera & Device Controls:** Switch front/rear cameras, adjust stream quality and alert sensitivity, capture snapshots, monitor tablet battery level, and toggle OLED dark screen mode to prevent burn-in during 24/7 operation.

---

## Architecture & Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend PWA | React 18, TypeScript, Vite 6, `vite-plugin-pwa`, React Router, `lucide-react`, `qrcode` |
| Media & Audio | WebRTC PeerConnection, Web Audio API spectral analyzer |
| Edge Backend | Cloudflare Workers + Static Assets + SQLite-backed Durable Objects (`RoomDO`) |
| Push Notifications | `ntfy.sh` background push alerts |
| Testing | Vitest + TypeScript strict checks (`lint` & `lint:worker`) |

---

## Local Development

```bash
npm install
npm test                         # Run Vitest test suite
npm run lint && npm run lint:worker
npm run dev                      # Start Vite dev server
```

To test the full Cloudflare Worker + Durable Objects signaling stack locally:

```bash
npm run build
npx wrangler dev --port 8787
```

---

## Deployment (Cloudflare Workers + Durable Objects)

The repository includes `wrangler.toml` preconfigured with Workers Static Assets and the `RoomDO` SQLite-backed Durable Object:

```bash
npm run build
npx wrangler deploy
```

### Optional TURN Secrets (for Cellular CGNAT Reliability)

Configure either **Cloudflare Realtime TURN** or **Metered.ca** as Worker secrets:

```bash
# Option A: Cloudflare Realtime TURN
npx wrangler secret put CF_TURN_KEY_ID
npx wrangler secret put CF_TURN_API_TOKEN

# Option B: Metered.ca
npx wrangler secret put METERED_APP_NAME
npx wrangler secret put METERED_API_KEY
```

---

## License

This project is licensed under the [MIT License](./LICENSE).
