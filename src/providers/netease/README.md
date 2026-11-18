# Netease Provider

This directory owns all Netease-specific code.

```text
netease/
├─ index.js          # provider interface
├─ adapter.js        # Netease response to Minimo model
├─ endpoints/        # Netease business endpoints
│  ├─ search.js
│  ├─ song/
│  ├─ lyric/
│  ├─ auth/
│  └─ favorites/
└─ protocol/
   ├─ request.js     # HTTP and server session protocol
   ├─ crypto.js      # Netease encryption
   ├─ options.js     # request options
   ├─ shared.js      # cookies, device ID and IP helpers
   ├─ config.json
   ├─ xeapi-key.js
   ├─ logger.js
   └─ data/          # protocol support data
```

`index.js` is the only module platform-neutral services should import.
`endpoints` describes what Netease operations are called, while `protocol`
describes how those calls are authenticated, encrypted and transported.
