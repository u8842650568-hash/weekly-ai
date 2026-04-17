function normalizeBaseUrl(baseUrl) {
  const s = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  if (!s) return 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  return s.replace(/\/+$/, '')
}

function normalizeMessages(messages) {
  if (!Array.isArray(messages)) return null
  const out = []
  for (const m of messages) {
    if (!m || typeof m !== 'object') return null
    const role = m.role
    const content = m.content
    if (role !== 'system' && role !== 'user' && role !== 'assistant') return null
    if (typeof content !== 'string') return null
    out.push({ role, content })
  }
  return out
}

async function deepseekChat(opts) {
  const apiKey = typeof opts?.apiKey === 'string' ? opts.apiKey.trim() : ''
  if (!apiKey) throw new Error('MISSING_API_KEY')

  const baseUrl = normalizeBaseUrl(opts?.baseUrl)
  const model = typeof opts?.model === 'string' && opts.model.trim() ? opts.model.trim() : 'deepseek-v3.2'
  const temperature = typeof opts?.temperature === 'number' && Number.isFinite(opts.temperature) ? opts.temperature : undefined

  const messages = normalizeMessages(opts?.messages)
  if (!messages || messages.length === 0) throw new Error('BAD_MESSAGES')

  if (typeof fetch !== 'function') throw new Error('FETCH_NOT_AVAILABLE')

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      ...(temperature === undefined ? {} : { temperature }),
    }),
  })

  const text = await res.text()
  let body = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }

  if (!res.ok) {
    const e = new Error('DEEPSEEK_CHAT_FAILED')
    e.status = res.status
    e.body = body
    throw e
  }

  const content = body?.choices?.[0]?.message?.content
  return { content: typeof content === 'string' ? content : '' }
}

module.exports = { deepseekChat }
