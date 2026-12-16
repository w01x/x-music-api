# QQ Music Provider

This adapter calls `qqmusic-api-enhanced` directly and maps its responses into
Minimo's platform-neutral contract. It does not use a global cookie store.

Search, detail, lyrics, playback and QR login run in-process. Anonymous users
can search and browse without connecting an account.

Public account binding is handled by `AccountService`. QR sessions can only be
read or cancelled by the anonymous Minimo user that created them. The QQ Cookie
is encrypted with AES-256-GCM and is never returned to the browser.

The upstream package supports Phone QQ QR, QQ Music app QR, WeChat QR, login
status validation and credential refresh.

## Implemented capabilities

- Search by keyword with page size and offset conversion.
- Track detail keyed by QQ `mid`.
- Decoded LRC, translation and optional word lyrics.
- Playback URL resolution from the enhanced VKey client.
- Cookie session recognition from the current Minimo user's encrypted binding.
- Range-capable audio proxying through `/v1/media/qq/:id`.
- Phone QQ, mobile QQ Music and WeChat QR login.
- Public QQ Music chart directory/detail through the `musicToplist` CGI.
- QQ playlist categories, category playlists and playlist detail.

Favorites and phone login remain disabled until their upstream contracts are
verified. The former environment-level QQ Cookie is intentionally unsupported
because it would give every Minimo user the same QQ identity.

## Risks

- QQ playback URLs contain short-lived vkeys and can require valid `uin` and
  `qqmusic_key`/`qm_keyst` cookies.
- Search and detail fields can differ between upstream versions; route paths
  are therefore configurable.
- Membership and copyright restrictions must be enforced by QQ and the user's
  authorized session. Minimo does not bypass them.
