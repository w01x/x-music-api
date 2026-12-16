# Minimo API

Minimo is a lightweight music API. This backend implements Netease, QQ Music
and Kugou provider adapters and reserves provider slots for Qishui and local
music.

## Run

Node.js 22 or newer is required.

```powershell
npm install
npm start
```

The service listens on `http://localhost:3000`.

Minimo creates an anonymous server-side session automatically. It is not a
registration requirement; it only gives music-platform bindings a stable data
owner. Web uses an HttpOnly cookie named `minimo_session`; Expo clients can use
the token returned by `POST /v1/auth/anonymous` as a Bearer token.

Mobile/WebView clients can configure:

```text
VITE_API_BASE_URL=https://music.example.com/api
VITE_BASE_URL=https://music.example.com/api/v1/legacy
VITE_AUTH_MODE=bearer
```

Use `cookie` mode for the same-origin web build. Use `bearer` mode for packaged
Android/Expo clients that store the session token in native secure storage.
The backend accepts `Authorization: Bearer <token>` on every session endpoint.

QQ Music uses `qqmusic-api-enhanced` in-process. Kugou's signing, device,
business and playback modules are bundled under `src/providers/kugou/native`,
so Minimo starts with only one backend process:

```powershell
npm start
```

The legacy HTTP transport remains available only for debugging and integration
tests by setting `KUGOU_PROVIDER_MODE=http` and `KUGOU_MUSIC_API_BASE`.

QQ account login is handled by the account API. The QQ Cookie is encrypted with
AES-256-GCM before being stored in SQLite and is never returned to a client:

```text
DATABASE_FILE=C:/Minimo/data/minimo.sqlite
CREDENTIAL_KEY_FILE=C:/Minimo/secrets/credential-master.key
CREDENTIAL_MASTER_KEY=<32-byte-base64-key>
MINIMO_FRONTEND_URL=https://music.example.com
MINIMO_EMAIL_SENDER_URL=https://mailer.example.com/send
MINIMO_EMAIL_SENDER_TOKEN=<mailer-token>
```

When neither `CREDENTIAL_MASTER_KEY` nor `CREDENTIAL_KEY_FILE` is provided,
Minimo creates a local key under the current user's `.minimo/secrets`
directory. Production should provide the master key through a secret manager.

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
   ├─ qq/                       # self-hosted QQMusicApi adapter
   ├─ kugou/
   │  ├─ index.js               # KugouProvider and data mapping
   │  ├─ native-client.js       # in-process route dispatcher
   │  └─ native/                # bundled Kugou request modules and signing
   ├─ shared/                   # shared upstream HTTP client
   └─ local/
```

## Public API

All resource endpoints identify the source platform explicitly.

```text
GET  /v1/providers
GET  /v1/home/:platform
POST /v1/auth/anonymous
POST /v1/auth/register/code
POST /v1/auth/register
POST /v1/auth/login
POST /v1/auth/verify-email
POST /v1/auth/resend-verification
POST /v1/auth/password/forgot
POST /v1/auth/password/reset
GET  /v1/auth/session
DELETE /v1/auth/session

POST   /v1/accounts/qq/qr
GET    /v1/accounts/qq/qr/:loginId
DELETE /v1/accounts/qq/qr/:loginId
GET    /v1/accounts/qq/status
DELETE /v1/accounts/qq

GET  /v1/search/hot?platform=netease
GET  /v1/search?platform=netease&q=keyword&type=song
GET  /v1/search?platform=qq&q=keyword&type=artist
GET  /v1/search?platform=kugou&q=keyword&type=album
GET  /v1/tracks/:platform/batch?ids=id1,id2,id3
GET  /v1/artists/:platform/:id
GET  /v1/tracks/netease/:id
GET  /v1/tracks/qq/:songmid
GET  /v1/tracks/kugou/:hash
GET  /v1/tracks/netease/:id/lyrics
GET  /v1/tracks/netease/:id/playback
GET  /v1/media/netease/:id
GET  /v1/tracks/qq/:songmid/lyrics
GET  /v1/tracks/qq/:songmid/playback
GET  /v1/media/qq/:songmid
GET  /v1/tracks/kugou/:hash/lyrics
GET  /v1/tracks/kugou/:hash/playback
GET  /v1/media/kugou/:hash

GET  /v1/session/netease/status
GET  /v1/session/qq/status
GET  /v1/session/kugou/status
POST /v1/session/netease/bind
POST /v1/session/kugou/bind
DELETE /v1/accounts/netease
DELETE /v1/accounts/kugou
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
POST   /v1/history/merge
DELETE /v1/history
```

`X-Music-Cookie` remains accepted as a legacy fallback, but bound Minimo
sessions use the server-stored encrypted credential first. Playback history is
owned by Minimo and is never read from a music platform.

For users with an active Minimo session, Netease, QQ and Kugou credentials are
stored server-side with AES-256-GCM encryption. Browsers only keep a
non-sensitive `server-managed` marker in Redux state. Anonymous platform
credentials expire after seven days. Inactive anonymous Minimo users are
removed after 30 days without an active session, with an immediate cleanup on
startup and a daily maintenance check thereafter.

`X-Client-Id` remains accepted for legacy clients, but new anonymous clients do
not store recent playback on the server.

Anonymous users keep recent playback in browser IndexedDB. `POST
/v1/history` is therefore reserved for registered email accounts and returns
HTTP 409 for anonymous users. Registered users can merge existing local history
through `POST /v1/history/merge`.

Email registration first requests a 4-digit code with `POST
/v1/auth/register/code`, then calls `POST /v1/auth/register` with `{ email,
password, code }`. Codes expire after five minutes, have a 30-second send
cooldown and allow at most five failed verification attempts.

Login uses `POST /v1/auth/login` with `{ email, password }` directly, without an
email code. Passwords are hashed with scrypt and stored in SQLite. In local
development without a mail sender, the registration code response includes a
one-time `devCode`. In production, configure either SMTP or the custom HTTP
mailer; registration is rejected when no production mail sender is configured.

Recommended SMTP configuration:

```text
SMTP_HOST=smtp.qq.com
SMTP_PORT=465
SMTP_SECURE=true
SMTP_USER=your-account@qq.com
SMTP_PASS=<app-specific-password>
MINIMO_EMAIL_FROM="Minimo <your-account@qq.com>"
```

Custom HTTP mailer fallback:

```text
MINIMO_EMAIL_SENDER_URL=https://mailer.example.com/send
MINIMO_EMAIL_SENDER_TOKEN=<mailer-token>
```

After filling the local `.env`, verify the real mail configuration without
registering an account:

```powershell
npm run email:test -- your-account@qq.com
```

`POST /v1/auth/resend-verification` requires the current Minimo session.
`POST /v1/auth/password/forgot` does not reveal whether an email exists.
`POST /v1/auth/password/reset` consumes a 30-minute one-time token, revokes all
existing sessions for the account, and returns a fresh session. Logging into an
existing Minimo account transfers compatible platform bindings from the current
anonymous session.

`GET /v1/search` accepts `type=song`, `artist`, `album` or `playlist`.
The default remains `song`, so existing callers keep receiving the `tracks`
field. Typed responses also expose a platform-neutral `items` array.

`GET /v1/tracks/:platform/batch` accepts up to 100 comma-separated IDs and
returns `{ platform, tracks, missing }`. A malformed or inaccessible track
does not fail the rest of the batch.

`GET /v1/home/:platform` aggregates hot searches, playlists, new albums
(where supported), chart summaries and one featured chart. Independent
sections use partial-failure isolation through `partialFailures`.

The old `/v1/session/qq/qr/*` routes are deprecated and return HTTP 410. Use
`/v1/accounts/qq/*` so every QR session belongs to the current Minimo user.

QQ supports Phone QQ QR (`qq`), QQ Music app QR (`mobile`) and WeChat QR
through `qqmusic-api-enhanced`. The current frontend adapter uses Phone QQ QR.
Kugou supports QR login and Cookie fallback through its self-hosted upstream.
Phone login and favorites remain outside the current Minimo provider contract.

Playback URLs must come from the user's own authorized session. Minimo does
not bypass memberships, DRM, geoblocking or other access controls.

Provider playback responses expose a canonical `/v1/media/:platform/:id`
proxy path. Clients should resolve it against the same public API base used
for `/v1` requests, for example `/api/v1/media/...` behind nginx or
`https://music.example.com/api/v1/media/...` for Android. The proxy supports
HTTP Range requests so seeking works consistently across Web and Android.

Set `TRUST_PROXY` explicitly when running behind a reverse proxy. The default
is `loopback`; use a hop count such as `1` when nginx runs on the same or a
known proxy network. Do not expose the backend directly while trusting
arbitrary `X-Forwarded-For` headers.
