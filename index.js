#!/usr/bin/env node
require('dotenv').config()

const { createApp } = require('./src/app')
const bootstrapNetease = require('./src/providers/netease/bootstrap')

async function startServer() {
  try {
    await bootstrapNetease()
  } catch (error) {
    console.warn('Netease bootstrap failed:', error.message)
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
