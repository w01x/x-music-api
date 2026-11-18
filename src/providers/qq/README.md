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
