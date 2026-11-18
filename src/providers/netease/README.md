# Netease Provider

This directory owns all Netease-specific code.

```text
netease/
├─ index.js          # provider interface and response mapping
└─ legacy/
   ├─ module/        # selected Netease endpoint implementations
   ├─ util/          # Netease request, crypto and cookie helpers
   └─ data/          # Netease runtime support data
```

The `legacy` name means these files retain the original Netease API client's
implementation style. They are wrapped by `index.js` and must not be imported
directly by platform-neutral services or routes.
