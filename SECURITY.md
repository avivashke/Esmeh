# Security Policy · מדיניות אבטחת מידע — Esmeh

## Supported Versions
Only the latest `main` branch deployed on Cloudflare Workers / Pages is supported with security updates.

## Reporting a Vulnerability
Please report security or privacy vulnerabilities privately to:
- **Email:** `avivashke95@gmail.com`
- **Target Response SLA:** Initial acknowledgment within 72 hours.

## Implemented Security & Privacy Controls
- Strict `Permissions-Policy: camera=(self), microphone=(self)` and `Referrer-Policy: no-referrer` preventing third-party framing, unauthorized media access, and URL secret leakage.
- Full HTTP security headers (`CSP`, `HSTS`, `X-Frame-Options: DENY`, `nosniff`, `Cross-Origin-Opener-Policy: same-origin`) applied across both `worker/src/index.ts` and `public/_headers`.
- Same-origin WebSocket & API checks, per-IP rate limiting, short-lived TURN credentials (TTL 3600s), and restricted `esmeh-*` `ntfy.sh` topic validation.
- Durable Object (`RoomDO`) peer cap, 64KB frame limit, strict `data:image/jpeg;base64` snapshot validation, and 24-hour snapshot TTL auto-purge.
- High-entropy `crypto.getRandomValues` room codes, PBKDF2-SHA256 + AES-256-GCM payload encryption, and URL fragment pairing (`#room=...`) stripping secrets from browser URL bars.
