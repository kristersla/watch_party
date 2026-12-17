# Zugspitze Mountain Documentary

A private synchronized YouTube watch-party prototype. The host adds a public or unlisted prerecorded YouTube video they have permission to share. Each participant explicitly loads the standard YouTube embed and marks readiness. The server stores only room state and the YouTube ID, not video files. Direct upload and media delivery are disabled. The previous upload implementation remains available in Git history.

## Run

Node.js 20+ is recommended. Set WATCHPARTY_HOST_KEY to a secret of at least 16 characters, then run npm start. PORT defaults to 3000 and BIND_HOST to 127.0.0.1. Use HTTPS for public access and a dedicated DATA_DIR for legacy room cleanup. Do not share host credentials. No FFmpeg or additional packages are needed.

## Synchronization

The server owns group play, pause and seek. Viewers report readiness, visibility, playback state and timestamped position. Group playback waits for readiness, pauses for sustained buffering and corrects sustained drift. Native host play/pause events are inferred with guards for programmatic commands. Standard YouTube controls allow individual quality and caption selection. The app preserves YouTube branding and ads. Fullscreen group controls auto-hide outside the iframe; YouTube owns the cursor inside its player. Frame-perfect synchronization is not guaranteed. Ads, buffering, visibility and embedding restrictions may interrupt playback.

Rooms are held in memory and disappear on restart. Up to four rooms and 30 members per room; videos up to three hours. This is a private experimental prototype.

## Test

Run npm test for unit tests. Run node scripts/smoke.mjs inside an isolated network namespace or with port 3101 free. The smoke test exercises the HTTP API without contacting YouTube. Test real playback with two visible browsers or separate devices.
