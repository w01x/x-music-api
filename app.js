#!/usr/bin/env node
const generateConfig = require('./generateConfig')

async function start() {
  process.env.ANONYMOUS_TOKEN = process.env.ANONYMOUS_TOKEN || ''

  await generateConfig()

  require('./server').serveNcmApi({
    checkVersion: true,
  })
}

start()
