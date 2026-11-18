# QQ Music Provider

Reserved provider slot. Do not expose production routes until licensing,
authentication and playback URL behavior have been verified.

## Candidate routes

The following routes were identified in a candidate Node.js implementation:

```text
/search
/search/quick
/song
/lyric
/song/url
/song/urls
/user/setCookie
```

The implementation is older and must be verified against the current platform.
In particular, the response shape for playback URLs and the Cookie refresh
process are not yet confirmed.

## Source-level findings

- Search uses `/search` with `key`, `pageNo`, `pageSize` and `t=0`.
- Song detail calls the QQ `music.pf_song_detail_svr` module with `song_mid`.
- Song identity is based on `songmid`; playback can also require
  `strMediaId/mediaId`. Playback uses the QQ vkey server, then combines a `purl`
  with a stream domain from `sip`.
- Playback requires `uin` and `qqmusic_key`/`qm_keyst` cookies. Playback URLs
  contain a vkey and must not be treated as permanent links.
- Lyrics are returned from QQ as base64 fields and the candidate decodes them
  into `lyric` and `trans`.
- The candidate's Cookie implementation writes user cookies into local JSON
  files and contains shared-account behavior. That part must not be reused for
  Minimo.
