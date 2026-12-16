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
  const { app, services } = createApp()
  const maintenanceIntervalMs = 30 * 24 * 60 * 60 * 1000
  const maintenanceCheckMs = 24 * 60 * 60 * 1000
  let lastMaintenanceAt = 0
  const runMaintenance = (force = false) => {
    const now = Date.now()
    if (!force && now - lastMaintenanceAt < maintenanceIntervalMs) {
      return
    }
    lastMaintenanceAt = now
    const expired =
      services.accounts.cleanupExpiredPlatformCredentials()
    const authCleanup =
      services.accounts.cleanupExpiredAuthRecords()
    const inactive =
      services.accounts.cleanupInactiveAnonymousUsers()
    console.log(
      `Minimo maintenance: expired credentials=${expired.deletedCredentials}, ` +
        `expired sessions=${authCleanup.deletedSessions}, ` +
        `expired auth tokens=${authCleanup.deletedEmailTokens}, ` +
        `inactive anonymous users=${inactive.deletedUsers}`,
    )
  }
  runMaintenance(true)
  const maintenanceTimer = setInterval(
    () => runMaintenance(false),
    maintenanceCheckMs,
  )
  maintenanceTimer.unref()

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
