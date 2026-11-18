# Netease Provider

This directory owns all Netease-specific code.

```text
netease/
├─ index.js          # provider interface
├─ mapper.js         # Netease response to Minimo model
├─ initialize.js     # anonymous session and xeapi key setup
├─ api/              # Netease business endpoints
│  ├─ search.js
│  ├─ song/
│  ├─ lyric/
│  ├─ auth/
│  └─ favorite/
└─ client/
   ├─ request.js     # HTTP protocol
   ├─ crypto.js      # Netease encryption
   ├─ options.js     # request options
   ├─ cookies.js     # cookie serialization
   ├─ device.js      # device and chain IDs
   ├─ ip.js          # China IP selection
   ├─ config.json
   ├─ xeapi-key.js
   ├─ logger.js
   └─ data/          # protocol support data
```

`index.js` is the only module platform-neutral services should import.
`api` describes which Netease operations are called, while `client` describes
how those calls are authenticated, encrypted and transported.
