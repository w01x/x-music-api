#!/usr/bin/env node
require('dotenv').config()

const generateConfig = require('./generateConfig')
const { startServer } = require('./server')

async function main() {
  try {
    await generateConfig()
  } catch (error) {
    // Netease may be temporarily unavailable. Keep the API process alive.
    console.warn('Netease bootstrap failed:', error.message)
  }

  await startServer()
}

main().catch((error) => {
  console.error('Minimo API failed to start:', error)
  process.exitCode = 1
})
