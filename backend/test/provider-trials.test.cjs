const assert = require('node:assert/strict')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { test } = require('node:test')
const { createVisionReader } = require('../dist/ocr/vision.js')
const { smsProvider } = require('../dist/registrations/student-review.js')
const { visionFixture } = require('../../scripts/demo-fixtures.cjs')

test('synthetic vision trial sends the image and rejects candidates without a supporting quote', async (t) => {
  let bad = false
  let request
  const server = createServer(async (incoming, response) => {
    let body = ''
    for await (const chunk of incoming) body += chunk
    request = JSON.parse(body)
    const candidate = { field: 'dateOfBirth', value: '2010-04-14', region: 'top',
      quote: bad ? 'No birth date visible' : 'Date of birth (AD) 2010-04-14' }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ candidates: [candidate] }) } }] }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const config = { VERIFICATION_AI_URL: 'http://127.0.0.1:' + server.address().port,
    VERIFICATION_AI_API_KEY: 'synthetic-test-key', VISION_AI_MODEL: 'synthetic-mock' }
  assert.equal(createVisionReader(config), undefined)
  const vision = createVisionReader({ ...config, PRAMAAN_SYNTHETIC_VISION: '1' })
  const input = { content: visionFixture(), mediaType: 'image/png' }
  const [result] = await vision(input)
  assert.equal(result.value, '2010-04-14')
  assert.equal(result.region, 'top')
  assert.equal(request.messages[0].role, 'system')
  assert.equal(request.messages[1].content[0].image_url.url, 'data:image/png;base64,' + input.content.toString('base64'))
  bad = true
  await assert.rejects(vision(input), /unsupported candidate/)
})

test('synthetic SMS is restricted to the configured destination and includes a dispatch key', async () => {
  const requests = []
  const config = { STUDENT_SMS_WEBHOOK_URL: 'https://sms.example.test/send',
    STUDENT_SMS_WEBHOOK_KEY: 'synthetic-test-key', STUDENT_SMS_ALLOWED_DESTINATION: '+15550101999' }
  const send = async (url, init) => {
    requests.push({ url: url.href, body: JSON.parse(init.body), headers: init.headers })
    return new Response(null, { status: 202 })
  }
  assert.equal(smsProvider('http://localhost', config, send), undefined)
  const provider = smsProvider('https://pramaan.example.test', config, send)
  assert.equal(await provider('+15550101777', 'Test', 'trial-1'), false)
  assert.equal(requests.length, 0)
  assert.equal(await provider('+1 555 010 1999', 'Synthetic link https://pramaan.example.test/#student/example', 'trial-2'), true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].headers['Idempotency-Key'], 'trial-2')
  assert.match(requests[0].body.message, /#student\/example/)
})
