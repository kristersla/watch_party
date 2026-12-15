# In Sync

A small, self-hosted synchronized video watch-party prototype. No external JavaScript dependencies or accounts are needed.

## Run locally

Requirements: Node.js 20+ and FFmpeg with libx264 and AAC support, both on PATH. Use a recent desktop Chromium browser (Chrome or Edge) with H.264/AAC Media Source support. Browser compatibility beyond this target is not verified.

On Windows, install Node.js and FFmpeg (for example `winget install OpenJS.NodeJS.LTS` and `winget install Gyan.FFmpeg`), then open a fresh terminal. On Ubuntu, install FFmpeg with `sudo apt install ffmpeg` and install a supported Node version.

From the extracted project directory:

```sh
npm start
```

Open http://localhost:3000. Create a room, upload a video, wait for preparation, then click **Enable playback** on each participant's browser (browser autoplay restrictions). The host can press Play even if someone is not ready; the group waits automatically. Viewers can mute their own sound but cannot control the shared timeline. Open a separate browser or private window to simulate a second participant; a copied tab may inherit the same session token.

For viewers on your local network, open the host computer's LAN IP and port 3000, create the room there, and share that address with the room code. Allow the port through your firewall if necessary. A localhost link only works on the host's computer. For viewers on different networks, deploy the Node process to an internet-accessible HTTPS server with FFmpeg, writable persistent storage and a reverse proxy configured for long uploads. Do not publicly expose this prototype without adding abuse controls and authentication.

## How synchronization works

- FFmpeg transcodes the upload to H.264/AAC (up to 1280 pixels wide) and produces independently decodable, approximately four-second fragmented MP4 chunks. It prepares the full video on the server first; browsers fetch only a moving window, not the whole file.
- Clients append those chunks to Media Source Extensions and keep approximately 32 seconds ahead, discarding older buffered media as playback progresses.
- The server alone owns the playback timeline and enforces host permissions. Viewers report their buffered duration, playback readiness and position every 250 ms. Start and resume require 20 seconds of buffer from every connected viewer, or the remaining video if shorter.
- A common future start timestamp (1.2 seconds ahead) lets everyone prepare for a coordinated start. Client/server clock offsets are estimated from round trips. Small drift is corrected by playback speed and larger drift by seeking.
- While playing, a participant reporting less than three seconds buffered, stalled media, or a stale connection pauses the group. Playback resumes only when every remaining participant is ready again. A participant is removed after ten seconds without a heartbeat so an abandoned tab does not block the room forever. New viewers joining an active room cause a group rebuffer.
- If the host pauses, the room remains paused until they press Play. Seeking also triggers group readiness checks before resuming when appropriate.

Exact zero latency and frame-accurate playback are not guaranteed: network delays, browser scheduling, clock estimation and decoder behavior affect precision. The protocol is designed to minimize drift, prevent most interruptions and recover automatically, not eliminate physical latency.

## Project layout

- `server.mjs`: HTTP server, room membership, authorization, upload, FFmpeg and media delivery.
- `sync.mjs`: room clock and buffering state machine.
- `public/`: browser interface and chunk playback client.
- `test/`: server-side synchronization tests (`npm test`).

## Prototype limits

The server stores room state in memory and videos on local disk. Restarting loses rooms; old upload directories need manual cleanup. Single-server only, one fixed video quality, maximum 2 GB source upload, maximum 30 people per room. Users with connections too slow for the encoded bitrate may repeatedly pause the group. No DRM, account system, adaptive bitrate, production security hardening or automatic storage expiry. Anyone who obtains an unguessable media URL can fetch the corresponding media; only upload videos you have the right to share. Host room tokens are separate from the invite codes and checked server-side.

## Verification

Five automated synchronization-state tests pass. The HTTP API was exercised with two separate participant tokens, a real FFmpeg-transcoded test video, segment retrieval, unauthorized viewer play rejection, and the all-ready playback transition. Full browser playback was not verified because the test environment blocks browser navigation, so real-device playback and timing should be tested locally before deploying.

## Private-host safeguards

Set `WATCHPARTY_HOST_KEY` to a secret of at least 16 characters before starting the server. It is required to create rooms; viewers use the invitation code. Keep the key out of Git and use HTTPS before exposing the app. Video segment requests require an active room token.

The server allows four rooms and one simultaneous upload/conversion, with a 10 GiB upload limit, three-hour video limit, single-thread encoding, and a 3 Mbps video peak target (plus audio). These are application-level restrictions; use systemd CPU and memory limits as well. The host can delete a prepared movie from the room. Rooms with no activity for an hour are cleaned up, and previous-run room directories inside DATA_DIR/rooms are removed at startup because room state is in memory. Give each service a dedicated DATA_DIR and do not share it between running instances. This is not a guarantee of zero network or disk impact.

## Upload quality

The host can select 720p (3 Mbps video peak target), 1080p (5 Mbps), or 1440p (10 Mbps) before uploading. The default is 720p. Output fits within the chosen dimensions without intentionally upscaling smaller sources, and is shared by all viewers. These are VBV peak targets, not guaranteed network throughput limits. Higher resolutions can take longer and may exceed the service memory budget for some source formats. Test on your hardware before screening. The smoke script accepts SMOKE_QUALITY=1080p or SMOKE_QUALITY=1440p to exercise actual high-resolution output using a short synthetic fixture.

## Remembered host access

Hosts can opt in to remember a browser for seven days. The browser stores a signed, expiring credential in origin-scoped local storage, not the original host key. It only grants room creation; each room still has its own token. Use Forget to clear the browser's copy; rotating WATCHPARTY_HOST_KEY invalidates all remembered credentials. Treat the signed credential as a secret. Use the private SSH tunnel or HTTPS for host authentication, since HTTP does not protect credentials in transit. Avoid enabling remembered access on shared computers.

## Player and preparation progress

The host sees upload progress followed by FFmpeg conversion progress, processed duration, speed and estimated remaining time. Estimates may fluctuate and are unavailable until enough information is available. The superfast H.264 preset replaces veryfast to reduce conversion time, at the cost of compression efficiency; resolution and VBV targets remain unchanged. The service should retain its existing CPU/memory limits. A full upload is still prepared before playback; the four-hour encoder timeout remains. The fullscreen control keeps custom synchronized controls available and falls back to an expanded viewport when native fullscreen is unavailable. Each viewer's volume is stored locally in their browser and is not synchronized.

## Cinema mode and fast preparation

Fullscreen overlays controls on top of the video and hides them after three seconds of inactivity during playback. Fill is the default and may crop image edges; Fit preserves the entire image. Letterboxing baked into the video may remain. Compatible MP4 H.264/AAC-LC stereo sources (or video without audio) within the selected resolution and bitrate can be repackaged without encoding; incompatible sources or unsuitable segment durations/bitrates fall back to encoding. Segment durations may vary in copy mode according to source keyframes. This is not a network bandwidth cap. Run SMOKE_MODE=copy with the smoke script to verify the copy path, and the default smoke mode for encoding. Both should run in the same isolated resource-limited test environment. Browser playback and seeking still require manual testing.

## YouTube room prototype

The host can add a public or unlisted prerecorded YouTube link (up to three hours). The VPS parses the ID but does not fetch, store, transcode or proxy video. Each participant explicitly loads the official embedded player, then marks readiness. Group controls coordinate time, play, pause and seek. Native YouTube controls, branding, ads, quality and fullscreen remain available; the room cannot guarantee identical quality, exact contiguous buffer length, ad timing or frame-accurate sync. A native local pause can require clicking Ready to watch again. YouTube controls are not obscured. Use only material you are entitled to share, and use the SSH tunnel or HTTPS for host credentials. This is a private experimental prototype; review YouTube API policies, privacy disclosure and content designation requirements before broader deployment. No YouTube Data API key is used. Browser testing with two devices is required.

YouTube Cinema mode uses the documented controls=0 player parameter; Standard mode uses controls=1. The setting is per-browser and defaults to Cinema. Changing it recreates the iframe at the room position; the viewer must mark readiness again and group playback may pause meanwhile. Standard mode restores native quality and caption controls. Group fullscreen keeps custom controls below the embed, not over it; YouTube branding, ads and other YouTube-managed overlays are not removed. Direct-upload fullscreen is unchanged.

Fullscreen group controls use an idle deadline checked with the playback loop, so moving into the YouTube iframe does not prevent the controls from hiding. They hide after 450 ms on leaving the controls or after 3 seconds of inactivity during playback; the bottom strip reveals them again. Space toggles group playback for the host when focus is on the application rather than an input or the embedded player. YouTube owns its internal cursor and center overlay.

Native YouTube play/pause state changes from the host can now change the room's playback intent. Guests cannot issue group controls. IFrame events do not identify whether a user or an internal player action caused them; the client suppresses inferred native actions during known API commands, readiness and fullscreen transitions. Browser testing remains necessary. The fullscreen reveal target is a blank 8px bottom edge, outside the iframe. The internal YouTube cursor is not controllable from the parent page.

YouTube sync uses timestamped client reports; the member list displays signed offset from the server timeline, with negative values indicating lag. The client seeks to correct larger deviations and uses nearby supported playback rates for smaller drift. Automatic seek events are excluded from inferred native host actions. Exact frame alignment and continuous rate control are not guaranteed by the embedded player; verify with two visible players and compare offsets. File-upload synchronization is unchanged.

Stability update: YouTube playback stays at 1x, uses a 1.35-second correction dead band and requires sustained drift before seeking during playback. Repeated seeks are spaced at least five seconds apart. The room waits for sustained transient buffering or severe drift before freezing; hidden, disconnected or unready participants still block playback. Automatic buffering no longer forces fullscreen controls to reopen, avoiding repeated iframe resizing. Timestamped offset diagnostics remain available. Direct uploads are unchanged.
