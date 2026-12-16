const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const KEY_VERSION = 1

function decodeMasterKey(value) {
  const key = Buffer.from(String(value || '').trim(), 'base64')
  if (key.length !== 32) {
    throw new Error('CREDENTIAL_MASTER_KEY 必须是 32 字节的 Base64 密钥')
  }
  return key
}

function loadOrCreateLocalKey(keyFile) {
  const absolute = path.resolve(keyFile)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  if (fs.existsSync(absolute)) {
    return decodeMasterKey(fs.readFileSync(absolute, 'utf8'))
  }

  const key = crypto.randomBytes(32)
  fs.writeFileSync(absolute, key.toString('base64'), {
    encoding: 'utf8',
    mode: 0o600,
    flag: 'wx',
  })
  return key
}

class CredentialVault {
  constructor({ masterKey, keyFile } = {}) {
    this.key = masterKey
      ? decodeMasterKey(masterKey)
      : loadOrCreateLocalKey(
          keyFile ||
            process.env.CREDENTIAL_KEY_FILE ||
            path.join(
              os.homedir(),
              '.minimo',
              'secrets',
              'credential-master.key',
            ),
        )
  }

  encrypt(plaintext, aad = '') {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(String(aad), 'utf8'))
    const encrypted = Buffer.concat([
      cipher.update(String(plaintext), 'utf8'),
      cipher.final(),
    ])
    return {
      encryptedPayload: encrypted.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      keyVersion: KEY_VERSION,
    }
  }

  decrypt({ encryptedPayload, iv, authTag }, aad = '') {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(iv, 'base64'),
    )
    decipher.setAAD(Buffer.from(String(aad), 'utf8'))
    decipher.setAuthTag(Buffer.from(authTag, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(encryptedPayload, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  }
}

module.exports = {
  CredentialVault,
}
