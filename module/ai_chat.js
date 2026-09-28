// AI 聊天（DeepSeek 代理）

const axios = require('axios')

module.exports = async (query) => {
  const apiKey = process.env.DEEPSEEK_API_KEY
  if (!apiKey) {
    return { status: 200, body: { code: 500, msg: '服务端未配置 DEEPSEEK_API_KEY' } }
  }

  const messages = query.messages
  if (!Array.isArray(messages) || messages.length === 0) {
    return { status: 200, body: { code: 400, msg: 'messages 不能为空' } }
  }

  try {
    const res = await axios.post(
      'https://api.deepseek.com/chat/completions',
      {
        model: 'deepseek-chat',
        messages,
        temperature: 0.7,
        stream: false,
      },
      {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        timeout: 60000,
      },
    )

    return { status: 200, body: { code: 200, data: res.data } }
  } catch (err) {
    const msg =
      err?.response?.data?.error?.message ||
      err?.message ||
      '调用 DeepSeek 失败'
    return { status: 200, body: { code: 500, msg } }
  }
}
