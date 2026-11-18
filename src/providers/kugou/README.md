# Kugou Provider

Reserved provider slot. Implement only after search, detail, lyrics and playback
are independently verified.

## Candidate routes

The candidate project is `MakcRe/KuGouMusicApi`, a self-hosted service rather
than an official Kugou consumer API.

```text
/search
/search/lyric
/lyric
/song/detail
/song/album
/song/relate
/song/versions
```

## Confirmed inputs

- Search uses `keywords`, `page`, `pagesize` and `type=song` for tracks.
- Search may require Cookie or Set-Cookie authentication; `error_code: 152`
  is an authentication-related failure signal.
- Search and playback may depend on device registration, login state and
  quality entitlements; anonymous search cannot be assumed to work.
- Track identity is based on Kugou `hash` and may also involve
  `album_audio_id`.
- Lyrics use a two-step flow:
  1. `/search/lyric?hash=...` returns lyric ID and accesskey.
  2. `/lyric?id=...&accesskey=...&fmt=lrc|krc&decode=true`.

## Still required

Search, track detail and playback responses must be inspected before mapping
them to `MusicTrack`. In particular, confirm the exact fields for title,
artists, album, cover, duration, playback URL, quality and expiry.

## Source-level findings

- Song search calls the Kugou Android `/v2/search/song` endpoint through the
  `complexsearch.kugou.com` router and requires authentication cookies.
- Playback candidates are `/song/url`, `/song/url/new`, `/song/url/auth` and
  `/song/url/auth/merge`. They use `hash` plus `album_audio_id`, optional auth
  and `open_time`, and may require login and a registered `dfid`.
- Device registration uses the risk registration flow and returns `dfid`.
- Session fields include `token`, `userid`, `mid`, `dfid`,
  `KUGOU_API_GUID` and `KUGOU_API_DEV`.
- Lyrics are decoded from a two-step lyric search/download flow and KRC lyrics
  may require the candidate's decoder.
- The candidate is a large, stateful implementation. Minimo should vendor only
  the required client modules and crypto helpers, not the entire API surface.
