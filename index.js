#!/usr/bin/env node
require('dotenv').config()

const { createApp } = require('./src/app')
const initializeNetease = require('./src/providers/netease/initialize')

async function startServer() {
  try {
    await initializeNetease()
  } catch (error) {
    console.warn('Netease initialization failed:', error.message)
  }

  const port = Number(process.env.PORT || 3000)
  const host = process.env.HOST || '0.0.0.0'
  const { app } = createApp()

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      console.log(`Minimo API listening on http://${host}:${port}`)
      resolve(server)
    })
    server.on('error', reject)
  })
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Minimo API failed to start:', error)
    process.exitCode = 1
  })
}

module.exports = {
  startServer,
}
