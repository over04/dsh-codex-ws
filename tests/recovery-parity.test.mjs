import assert from 'node:assert/strict'
import { test } from 'node:test'
import { errorFinish, providerFailure, retryDelay } from '../src/features/failure.ts'
import { RetryBudget, TransportError, httpFailure, httpResponseError, requestRetryDelay, resetError, transientEvent, waitForRetry } from '../src/features/recovery.ts'

const advice = seconds => ({ 'Retry-After': seconds })
const failed = (code, message, headers) => ({ type: 'response.failed', response: { error: { code, message, headers } } })
const wrapped = (status, code, headers) => ({ type: 'error', status, error: { code }, headers })
const failure = e => errorFinish(e).reason.failure
const one = error => new RetryBudget(1, 'auto').decide(error, false)
const backoff = value => assert.ok(value >= 180 && value < 220, 'expected initial backoff, got ' + value)

test('Retry-After accepts only HTTP dates and integer seconds, including expired advice', () => {
  for (const value of ['', '-1', '+1', '1.5', '2026-01-01', 'invalid', '18446744073709551615', '\n5\n']) {
    assert.equal(retryDelay(advice(value)), undefined, value)
  }
  assert.equal(retryDelay({ 'retry-after-ms': '5000' }), undefined)
  assert.equal(retryDelay(advice('Thu, 01 Jan 1970 00:00:00 GMT')), 0)
  assert.equal(retryDelay(advice('\t5\t')), 5000)
  assert.equal(retryDelay(advice(0)), 0)
  assert.equal(retryDelay({ ...advice(5), 'retry-after': '30' }), 30000)
})

test('only typed failed rate limits parse text; nested retry advice wins over outer headers', t => {
  t.mock.method(performance, 'now', () => 0)
  for (const [code, text, ms] of [['slow_down', 'Try again in 28ms.', 28],
    ['rate_limit_exceeded', 'Please try again in 11.054s.', 11054], ['slow_down', 'Try again in 35 seconds.', 35000]]) {
    const event = failed(code, text)
    assert.equal(one(transientEvent(event)), ms)
    assert.equal(providerFailure(event).providerRetryAfterMs, ms)
    assert.equal(one(transientEvent(failed(code, text, advice('4')))), 4000)
  }
  backoff(one(transientEvent(failed('server_error', 'Try again in 3s'))))
  backoff(one(transientEvent(failed('rate_limit_exceeded', 'Rate limit reached'))))
  const event = wrapped(429, 'rate_limit_exceeded', advice('12'))
  event.error.headers = advice('7')
  assert.equal(one(transientEvent(event)), 7000)
  event.error.headers = advice('\n3\n')
  assert.equal(one(transientEvent(event)), 12000)
  assert.equal(one(resetError(event, false)), 12000)
})

test('429 quota, spend and usage denials stop before retries or fallback, even with advice', () => {
  for (const detail of [{ type: 'usage_limit_reached', code: 'spend_limit_reached' },
    { type: 'usage_limit_reached' }, { type: 'usage_not_included' }, { type: 'insufficient_quota' },
    ...['insufficient_quota', 'organization_usage_limit_exceeded', 'credit_balance_exhausted',
      'api_key_spend_limit_exceeded', 'organization_spend_limit_exceeded', 'project_spend_limit_exceeded'].map(code => ({ code }))]) {
    const error = httpResponseError(429, advice('2'), { error: detail })
    assert.equal(requestRetryDelay(error, 0, 4), undefined)
    assert.throws(() => one(error), e => e === error && !e.exhausted)
    assert.equal(failure(error).code, 'QUOTA')
    assert.equal(transientEvent({ type: 'error', status: 429, headers: advice('2'), error: detail }), undefined)
  }
  for (const code of ['api_key_spend_limit_exceeded', 'project_spend_limit_exceeded', 'organization_spend_limit_exceeded',
    'budget_reached', 'insufficient_quota', 'usage_not_included', 'credit_balance_exhausted']) {
    const event = failed(code, 'Try again in 2s', advice(2))
    assert.equal(transientEvent(event), undefined)
    assert.equal(providerFailure(event).code, 'QUOTA')
  }
})

test('ordinary auth errors consume the budget and retain AUTH; explicit runtime and workspace denials stop', () => {
  for (const status of [401, 403]) {
    const error = httpResponseError(status, { ...advice(0), 'X-Request-Id': 'r1', 'set-cookie': 'private' },
      { error: { code: 'invalid_api_key', message: 'ordinary credential error' } })
    const budget = new RetryBudget(1, 'auto')
    assert.equal(budget.decide(error, false), 0)
    assert.equal(budget.decide(error, false), 0)
    assert.equal(budget.http, true)
    assert.equal(budget.decide(error, false), 0)
    assert.throws(() => budget.decide(error, false), e => e.exhausted)
    assert.deepEqual(failure(error), { code: 'AUTH', status, requestId: 'r1', message: 'ordinary credential error', providerRetryAfterMs: 0 })
    assert.doesNotMatch(JSON.stringify(error), /private/)
    for (const code of ['runtime_assertion_invalid', 'runtime_instance_paused', 'runtime_instance_revoked', 'invalid_agent_instance_assertion']) {
      const body = { error: { code } }
      assert.throws(() => one(httpResponseError(status, {}, body)), e => !e.exhausted)
      const handshake = new TransportError('rejected', { phase: 'connect' })
      handshake.status = status
      handshake.headers = { 'X-Error-Json': Buffer.from(JSON.stringify(body)).toString('base64') }
      assert.throws(() => one(handshake), e => e === handshake && !e.exhausted)
    }
  }
  for (const code of ['codex_workspace_access_denied', 'invalid_workspace_selected', 'access_program_not_enabled', 'daybreak_red_strong_session_required']) {
    assert.throws(() => one(httpResponseError(403, {}, { detail: { code } })), e => !e.exhausted)
  }
  assert.equal(transientEvent(wrapped(404, 'model_not_found')), undefined)
  backoff(one(transientEvent(wrapped(404, 'other'))))
  backoff(one(httpResponseError(422, {}, {})))
  assert.throws(() => one(httpResponseError(400, advice(1), {})), e => !e.exhausted)
})

test('typed provider errors and completed or billed work cannot trigger a speculative replay', () => {
  for (const code of ['model_not_found', 'invalid_prompt', 'inference_hook_denied', 'invalid_audio_format', 'context_length_exceeded',
    'content_policy_violation', 'flex_unavailable', 'cyber_policy', 'bio_policy', 'misalignment_policy_violation']) {
    assert.equal(transientEvent(failed(code, 'server_error', advice(0))), undefined, code)
  }
  const incomplete = reason => ({ type: 'response.incomplete', response: { incomplete_details: { reason } } })
  assert.equal(transientEvent(incomplete('max_output_tokens')), undefined)
  backoff(one(transientEvent(incomplete('content_filter'))))
  const usage = { input_tokens: 7 }
  assert.equal(transientEvent({ ...wrapped(503, 'server_error'), usage }), undefined)
  const error = httpResponseError(503, advice(0), { error: { usage, param: 'input' } })
  assert.equal(error.usage, usage)
  assert.equal(error.param, 'input')
  assert.equal(requestRetryDelay(error, 0, 4), undefined)
  assert.throws(() => one(error), e => e === error && e.workStarted)
  assert.equal(requestRetryDelay(httpFailure('ECONNRESET', true, false), 0, 4), undefined)
})

test('server-directed errors require advice at stream level, not at HTTP request level', () => {
  for (const code of ['server_is_overloaded', 'policy_capacity_unavailable']) {
    const http = httpResponseError(503, {}, { error: { code } })
    backoff(requestRetryDelay(http, 0, 4))
    assert.throws(() => one(http), e => e.exhausted)
    for (const event of [failed(code), wrapped(503, code), wrapped(undefined, code)]) {
      const error = transientEvent(event)
      assert.equal(requestRetryDelay(error, 0, 4), undefined)
      assert.throws(() => one(error), e => e.exhausted)
    }
    assert.equal(one(transientEvent(failed(code, '', advice(0)))), 0)
  }
  assert.throws(() => one(httpResponseError(429, {}, { error: { code: 'slow_down', message: 'Try again in 4s' } })), e => e.exhausted)
  backoff(one(httpResponseError(503, {}, { error: { code: 'slow_down' } })))
})

test('first WS retry only reports long directed 429 or overload; HTTP and subsequent retries always report', t => {
  t.mock.method(performance, 'now', () => 0)
  for (const [status, code, seconds, visible] of [[429, 'rate_limit_exceeded', 10, true], [429, 'slow_down', 9, false],
    [503, 'server_is_overloaded', 10, true], [503, 'policy_capacity_unavailable', 60, false], [502, 'other', 60, false]]) {
    const budget = new RetryBudget(2, 'auto')
    const seen = []
    const decide = () => budget.decide(transientEvent(wrapped(status, code, advice(seconds))), false, false, n => seen.push(n))
    assert.equal(decide(), seconds * 1000)
    assert.equal(seen.length, Number(visible))
    decide()
    assert.deepEqual(seen.at(-1), { kind: 'retry', attempt: 2, limit: 2 })
    assert.equal(decide(), seconds * 1000)
    assert.deepEqual(seen.at(-1), { kind: 'fallback' })
    decide()
    assert.deepEqual(seen.at(-1), { kind: 'retry', attempt: 1, limit: 2 })
  }
})

test('header time, stream retries and fallback share the same monotonic deadline', t => {
  let now = 2000
  t.mock.method(performance, 'now', () => now)
  const error = httpResponseError(503, advice(10), {}, '', 0)
  assert.equal(requestRetryDelay(error, 0, 4), 8000)
  now = 3500
  const budget = new RetryBudget(0, 'auto')
  assert.equal(budget.decide(error, false), 6500)
  now = 12_000
  assert.equal(failure(error).providerRetryAfterMs, 0)
  assert.equal(one(error), 0)
})

test('long server deadlines stay cancellable without overflowing the Node timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const pending = waitForRetry(2_147_483_648, controller.signal)
  t.mock.timers.tick(2_147_483_647)
  await Promise.resolve()
  controller.abort()
  await assert.rejects(pending, e => e.code === 'ABORTED')
})
