# Qishui Provider

Reserved provider slot. It remains disabled until the implementation and its
request/response contract have been inspected.

## Reference project

- `guowenye/qishui-api`

This project is useful for learning route structure, but `/media/player`
returns redacted playback fields by default. A redacted response is not
evidence that a directly playable URL is available.

## Candidate routes

The following routes are reported by a candidate Node.js implementation:

```text
/search
/track/detail
/lyric
/media/player
/download/url
/auth/qrcode
/auth/qrcode/status
/auth/me
```

## Source-level findings

- Search calls the PC endpoint `/luna/pc/search/track` with `keywords` and
  `cursor`. It may require Cookie or signature headers.
- Track detail calls `/luna/pc/track_v2` with `track_id`, `media_type` and
  `queue_type`.
- Track IDs are numeric strings. The normalizer exposes `id`, `name`,
  `duration`, `vid`, `media_type`, `album`, `artists` and `stats`.
- Playback metadata calls `/luna/media-player`. The raw upstream can contain
  `url_player_info`, `video_model`, `play_auth` and `spade_a`; the candidate
  service intentionally redacts them in `/media/player`.
- The source also resolves playback from the H5 SEO track response by parsing
  `track_player.video_model`, selecting the first `video_list` item and reading
  `main_url` or `backup_url`.
- Encrypted playback may require `spade_a`, a 32-character AES key and
  AES-CTR decryption. The candidate decryptor works on complete buffers, which
  is not sufficient for Minimo's Range-based streaming requirement.
- QR login uses `/passport/web/get_qrcode/` and
  `/passport/web/check_qrconnect/`; the successful flow returns a `sessionid`.

## Open questions

- Which search response fields are stable across accounts and regions?
- Which Cookie or signature headers are mandatory in production?
- What is the actual URL lifetime?
- Can AES-CTR decryption be implemented as bounded-memory streaming with Range?
- What authorization and licensing constraints apply?

The provider is not considered usable until search, detail, lyrics, playback
and session tests pass with redacted fixtures.
