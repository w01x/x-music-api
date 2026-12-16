require('dotenv').config()

const { createEmailSender } = require('../src/services/email-sender')

async function main() {
  const sender = createEmailSender()
  if (!sender.configured) {
    throw new Error(
      '邮件服务未配置。请先在 .env 中填写完整的 SMTP_* 配置。',
    )
  }
  const recipient = String(
    process.argv[2] ||
      process.env.SMTP_USER ||
      process.env.MINIMO_EMAIL_FROM ||
      '',
  ).trim()
  if (!recipient) {
    throw new Error('请指定测试收件邮箱')
  }
  await sender.sendTest({ to: recipient })
  console.log(`测试邮件已发送至 ${recipient}`)
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
