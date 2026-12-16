const axios = require('axios')
const nodemailer = require('nodemailer')

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback
  return ['1', 'true', 'yes', 'on'].includes(
    String(value).trim().toLowerCase(),
  )
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function createEmailSender({
  endpoint = process.env.MINIMO_EMAIL_SENDER_URL,
  token = process.env.MINIMO_EMAIL_SENDER_TOKEN,
  smtpHost = process.env.SMTP_HOST,
  smtpPort = process.env.SMTP_PORT,
  smtpSecure = process.env.SMTP_SECURE,
  smtpUser = process.env.SMTP_USER,
  smtpPass = process.env.SMTP_PASS,
  from = process.env.MINIMO_EMAIL_FROM || process.env.SMTP_USER,
  transporter,
} = {}) {
  const httpConfigured = Boolean(String(endpoint || '').trim())
  const hasSmtpCredentials =
    !String(smtpUser || '').trim() ||
    Boolean(String(smtpPass || '').trim())
  const smtpConfigured = Boolean(
    transporter ||
      (String(smtpHost || '').trim() &&
        String(from || '').trim() &&
        hasSmtpCredentials),
  )
  const mode = smtpConfigured ? 'smtp' : httpConfigured ? 'http' : 'none'
  const configured = mode !== 'none'
  const port = Number(smtpPort) || 587
  const secure = parseBoolean(smtpSecure, port === 465)
  const mailer =
    mode === 'smtp'
      ? transporter ||
        nodemailer.createTransport({
          host: String(smtpHost).trim(),
          port,
          secure,
          auth:
            smtpUser || smtpPass
              ? {
                  user: String(smtpUser || ''),
                  pass: String(smtpPass || ''),
                }
              : undefined,
        })
      : null

  async function sendHttp(payload) {
    if (!httpConfigured) return
    await axios.post(String(endpoint), payload, {
      timeout: 15_000,
      headers: token
        ? { Authorization: `Bearer ${token}` }
        : undefined,
    })
  }

  async function sendSmtp({ to, subject, text, html }) {
    if (!mailer) return
    await mailer.sendMail({
      from: String(from || '').trim(),
      to,
      subject,
      text,
      html,
    })
  }

  return {
    configured,
    mode,

    async sendVerification({ to, verificationUrl, expiresAt }) {
      if (!configured) return
      if (mode === 'smtp') {
        const safeUrl = escapeHtml(verificationUrl)
        await sendSmtp({
          to,
          subject: '验证你的 Minimo 邮箱',
          text: [
            '欢迎使用 Minimo。',
            `请在 1 小时内打开以下链接验证邮箱：${verificationUrl}`,
            '如果这不是你的操作，可以忽略这封邮件。',
          ].join('\n\n'),
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#171820;line-height:1.7">
              <h2 style="margin:0 0 16px">验证你的 Minimo 邮箱</h2>
              <p>欢迎使用 Minimo。请在 1 小时内点击下方按钮完成验证。</p>
              <p>
                <a href="${safeUrl}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#7048e8;color:#fff;text-decoration:none">
                  验证邮箱
                </a>
              </p>
              <p style="word-break:break-all;color:#666">${safeUrl}</p>
              <p style="color:#888">如果这不是你的操作，可以忽略这封邮件。</p>
            </div>
          `.trim(),
        })
        return
      }
      await sendHttp({
        type: 'minimo_email_verification',
        to,
        verificationUrl,
        expiresAt,
      })
    },

    async sendPasswordReset({ to, resetUrl, expiresAt }) {
      if (!configured) return
      if (mode === 'smtp') {
        const safeUrl = escapeHtml(resetUrl)
        await sendSmtp({
          to,
          subject: '重置你的 Minimo 密码',
          text: [
            '我们收到了重置 Minimo 密码的请求。',
            `请在 30 分钟内打开以下链接设置新密码：${resetUrl}`,
            '如果这不是你的操作，可以忽略这封邮件，你的密码不会改变。',
          ].join('\n\n'),
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#171820;line-height:1.7">
              <h2 style="margin:0 0 16px">重置你的 Minimo 密码</h2>
              <p>我们收到了重置 Minimo 密码的请求。请在 30 分钟内完成操作。</p>
              <p>
                <a href="${safeUrl}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#7048e8;color:#fff;text-decoration:none">
                  设置新密码
                </a>
              </p>
              <p style="word-break:break-all;color:#666">${safeUrl}</p>
              <p style="color:#888">如果这不是你的操作，可以忽略这封邮件，你的密码不会改变。</p>
            </div>
          `.trim(),
        })
        return
      }
      await sendHttp({
        type: 'minimo_password_reset',
        to,
        resetUrl,
        expiresAt,
      })
    },

    async sendLoginCode({ to, code, expiresAt }) {
      if (!configured) return
      if (mode === 'smtp') {
        const safeCode = escapeHtml(code)
        await sendSmtp({
          to,
          subject: '你的 Minimo 登录验证码',
          text: [
            '你的 Minimo 登录验证码是：',
            String(code),
            '验证码 5 分钟内有效。如果不是你本人操作，请忽略这封邮件。',
          ].join('\n\n'),
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#171820;line-height:1.7">
              <h2 style="margin:0 0 16px">Minimo 登录验证码</h2>
              <p>请输入以下 4 位验证码完成登录：</p>
              <p style="margin:20px 0;font-size:32px;font-weight:700;letter-spacing:10px;color:#7048e8">${safeCode}</p>
              <p style="color:#888">验证码 5 分钟内有效。如果不是你本人操作，请忽略这封邮件。</p>
            </div>
          `.trim(),
        })
        return
      }
      await sendHttp({
        type: 'minimo_email_login_code',
        to,
        code,
        expiresAt,
      })
    },

    async sendRegistrationCode({ to, code, expiresAt }) {
      if (!configured) return
      if (mode === 'smtp') {
        const safeCode = escapeHtml(code)
        await sendSmtp({
          to,
          subject: '你的 Minimo 注册验证码',
          text: [
            '你的 Minimo 注册验证码是：',
            String(code),
            '验证码 5 分钟内有效。如果不是你本人操作，请忽略这封邮件。',
          ].join('\n\n'),
          html: `
            <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#171820;line-height:1.7">
              <h2 style="margin:0 0 16px">Minimo 注册验证码</h2>
              <p>请输入以下 4 位验证码完成注册：</p>
              <p style="margin:20px 0;font-size:32px;font-weight:700;letter-spacing:10px;color:#7048e8">${safeCode}</p>
              <p style="color:#888">验证码 5 分钟内有效。如果不是你本人操作，请忽略这封邮件。</p>
            </div>
          `.trim(),
        })
        return
      }
      await sendHttp({
        type: 'minimo_registration_code',
        to,
        code,
        expiresAt,
      })
    },

    async sendTest({ to = from } = {}) {
      if (!configured) {
        throw new Error('邮件服务尚未完成配置')
      }
      if (mode === 'smtp') {
        await sendSmtp({
          to,
          subject: 'Minimo 邮件配置测试',
          text: 'Minimo SMTP 配置正常，可以发送账户验证邮件。',
          html: '<p>Minimo SMTP 配置正常，可以发送账户验证邮件。</p>',
        })
        return
      }
      await sendHttp({
        type: 'minimo_email_test',
        to,
        message: 'Minimo HTTP 邮件服务配置测试',
      })
    },
  }
}

module.exports = {
  createEmailSender,
}
