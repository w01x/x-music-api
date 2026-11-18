# Qishui Provider

Reserved provider slot. It remains disabled until the implementation and its
request/response contract have been inspected.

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

## Open questions

- Which fields are stable for track ID, title, artists, album and duration?
- Does `/media/player` return a directly playable URL, or encrypted media that
  requires `spade_a` and AES-CTR decryption?
- Which headers and cookies are required for search, detail and playback?
- What is the actual URL lifetime?
- Can media be streamed with HTTP Range after decryption, and what is the
  bounded-memory implementation?
- What authorization and licensing constraints apply?

The provider is not considered usable until search, detail, lyrics, playback
and session tests pass with redacted fixtures.
