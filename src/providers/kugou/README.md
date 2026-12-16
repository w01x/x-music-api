# Kugou Provider

This adapter runs the required KuGou request modules inside the Minimo API
process and maps their responses to Minimo's platform-neutral contract. A
separate KuGouMusicApi server is no longer required during normal operation.

## Configuration

```text
KUGOU_PROVIDER_MODE=native
KUGOU_MUSIC_SEARCH_PATH=/search
KUGOU_MUSIC_DETAIL_PATH=/privilege/lite
KUGOU_MUSIC_LYRIC_SEARCH_PATH=/search/lyric
KUGOU_MUSIC_LYRIC_PATH=/lyric
KUGOU_MUSIC_PLAYBACK_PATH=/song/url
KUGOU_MUSIC_QR_KEY_PATH=/login/qr/key
KUGOU_MUSIC_QR_CHECK_PATH=/login/qr/check
```

`KUGOU_PROVIDER_MODE=http` plus `KUGOU_MUSIC_API_BASE` is retained only for
legacy HTTP debugging and integration tests.

## Implemented capabilities

- Search by keyword with page size and offset conversion.
- Track detail keyed by Kugou `hash`.
- Two-step lyric lookup and decoded LRC retrieval.
- Playback URL resolution using `hash`, `album_id` and `album_audio_id` when
  detail data is available. Logged-in requests follow the upstream chain:
  `/song/url`, `/user/verify`, `/song/auth`, then `/song/url/auth`.
  `/song/url/new` is used only as the final fallback because the upstream
  documents that its audio can be encrypted. Minimo does not call
  `/song/url/auth/merge` by default because the checked upstream revision can
  terminate its process when the inner `/song/auth` request rejects.
- Cookie session recognition.
- Range-capable audio proxying through `/v1/media/kugou/:id`.
- Ranking directory, ranking detail and paginated ranking tracks through
  `/v1/browse/charts`.
- Playlist category, list and detail browsing through `/v1/browse/playlists`.

Favorites remain disabled. QR and phone login routes are implemented through
the upstream service; real SMS delivery depends on Kugou's current risk rules
and has not been treated as verified without a real user login.

## Risks

- Search and playback can require Cookie or device-registration state.
- Kugou may return HTTP 502 for business validation failures, so Minimo reads
  the business error text instead of exposing only the gateway-style status.
- Invalid `dfid=undefined` cookies from device registration are discarded so
  they cannot override the upstream device identifier.
- Playback quality depends on login state and quality entitlements.
- Route paths can differ between KuGouMusicApi versions, so they are
  configurable.
- Minimo forwards only playback URLs returned to the user's authorized session
  and does not bypass copyright or membership controls.
