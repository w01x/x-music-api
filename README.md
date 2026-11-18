# Minimo API

Minimo is a lightweight music API. This backend currently implements Netease
and reserves provider slots for Qishui, QQ Music, Kugou and local music.

## Run

Node.js 22 or newer is required.

```powershell
npm install
npm start
```

The service listens on `http://localhost:3000`.

## Structure

```text
index.js                         # process entry and HTTP startup
src/
├─ app.js                       # Express composition
├─ routes.js                    # public /v1 routes
├─ music-service.js             # provider dispatch and metadata cache
├─ history-service.js           # Minimo-owned playback history
├─ metadata-cache.js            # bounded in-memory metadata cache
├─ audio-proxy.js               # controlled streaming proxy
├─ errors.js
└─ providers/
   ├─ registry.js
   ├─ netease/
   │  ├─ index.js               # NeteaseProvider
   │  ├─ mapper.js              # Netease to Minimo model
   │  ├─ api/                   # Netease business endpoints
   │  ├─ client/                # HTTP, crypto, cookie and device logic
   │  └─ initialize.js          # anonymous session initialization
   ├─ qishui/
   ├─ qq/
   ├─ kugou/
   └─ local/
```

## Public API

All resource endpoints identify the source platform explicitly.

```text
GET  /v1/providers
GET  /v1/search?platform=netease&q=keyword
GET  /v1/tracks/netease/:id
GET  /v1/tracks/netease/:id/lyrics
GET  /v1/tracks/netease/:id/playback
GET  /v1/media/netease/:id

GET  /v1/session/netease/status
POST /v1/session/netease/qr/key
POST /v1/session/netease/qr/create
GET  /v1/session/netease/qr/check?key=...
POST /v1/session/netease/phone/code
POST /v1/session/netease/phone/verify
POST /v1/session/netease/phone/login

GET  /v1/favorites?platform=netease&uid=...
POST /v1/favorites/netease/:id

GET    /v1/history
POST   /v1/history
DELETE /v1/history
```

Netease cookies are sent with the `X-Music-Cookie` header. Playback history is
stored by Minimo and is never read from a music platform.

The `X-Client-Id` header separates playback history for different clients.
