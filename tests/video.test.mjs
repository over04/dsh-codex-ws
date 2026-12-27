import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowsVideo, VIDEO_MAX_BYTES, videoType } from '../src/shared/contracts.ts'
import { createVideoStore } from '../src/features/video.ts'
import { projectOptions, buildCreateBody } from '../src/features/responses.ts'
import { registerStateRoute } from '../src/host/state.ts'
import { byteRange } from '../src/host/video-playback.ts'
import { registerVideoSubmit } from '../src/client/video-submit.ts'
import { readVideoReference, videoPaths } from '../src/client/video-reference.ts'
import { timeLabel } from '../src/client/video-card.ts'

const model = 'gpt-6.3-astra'
const provider = 'demo'
const ref = { name: 'Demo.WebM', bytes: 4, attachmentId: 'sha256:' + 'a'.repeat(64) }
const settings = { sseUrl: 'https://relay.invalid/v1/responses', apiKey: 'test-fixture', source: 'dsh', streamIdleTimeoutMs: 12000 }
const file = { type: 'file', attachment: ref }
const text = { type: 'text', text: 'look' }
const video = { type: 'input_video_reference', execution: 'server', file_id: 'file-demo' }

test('video is opt-in even for official names; explicit choices are isolated by provider and model and survive reload', async t => {
  const home = process.env.DSH_HOME
  const dir = mkdtempSync(join(tmpdir(), 'dsh-video-'))
  process.env.DSH_HOME = dir
  t.after(() => {
    if (home === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = home
    rmSync(dir, { recursive: true, force: true })
  })
  const routes = [{ provider: 'official', profile: { baseURL: 'https://api.openai.com/v1/' } },
    { provider, profile: { baseURL: 'https://relay.invalid/v1', models: [{ id: model }] } }]
  let handler
  const mount = () => registerStateRoute({
    effect: setup => t.after(setup()),
    webServer: { register(route) { handler = route.handler; return () => {} } },
  }, {}, () => routes)
  let state = mount()
  async function save(data, code = 200) {
    const res = { setHeader() {}, end() {} }
    await handler({ method: 'POST', on(key, fn) {
      if (key === 'data') fn(Buffer.from(JSON.stringify({ provider, ...data })))
      if (key === 'end') fn()
    } }, res)
    assert.equal(res.statusCode, code)
  }
  const enabled = (i, name = model) => allowsVideo(state.capabilities(routes[i]), name)
  await save({ model, allowVideo: true }, 409)
  await save({ provider: 'official', enabled: true })
  await save({ enabled: true })
  assert.equal(enabled(0), false)
  assert.equal(enabled(0, 'different'), false)
  assert.equal(enabled(1), false)
  await save({ model: 'not-saved', allowVideo: true }, 409)
  await save({ model, allowVideo: 'true' }, 400)
  await save({ model, allowVideo: true, allowPersistent: true }, 400)
  await save({ model, allowVideo: true })
  await save({ provider: 'official', model, allowVideo: false })
  state = mount()
  assert.equal(enabled(0), false)
  assert.equal(enabled(1), true)
  await save({ enabled: false })
  assert.equal(enabled(1), false)
  await save({ enabled: true })
  assert.equal(enabled(1), true)
})

test('video upload is streamed to the chosen channel, bounded, abortable and scoped to its account and session', async t => {
  let count = 0
  const old = globalThis.fetch
  t.after(() => { globalThis.fetch = old })
  globalThis.fetch = async (url, request) => {
    assert.equal(url.href, 'https://relay.invalid/v1/files')
    assert.equal(request.redirect, 'error')
    const data = await new Response(request.body).arrayBuffer()
    assert.equal(Number(request.headers['content-length']), data.byteLength)
    const form = await new Response(data, { headers: request.headers }).formData()
    assert.equal(form.get('purpose'), 'user_data')
    assert.equal(form.get('file').type, 'video/webm')
    assert.equal(await form.get('file').text(), 'abcd')
    assert.equal(form.get('expires_after[anchor]'), 'created_at')
    count++
    if (count === 1) return new Response(null, { status: 413 })
    return Response.json({ id: 'file-' + count })
  }
  const upload = createVideoStore(async function* () { yield Buffer.from('ab'); yield Buffer.from('cd') })
  const send = (session = 's1', cfg = settings) => upload(ref, cfg, provider, session)
  await assert.rejects(send(), /413/)
  assert.deepEqual(await send(), { ...video, file_id: 'file-2' })
  await send()
  await send('s2')
  await send('s2', { ...settings, apiKey: 'second-fixture' })
  assert.equal(count, 4)
  await assert.rejects(upload(ref, settings, provider, 's1', AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(upload({ ...ref, bytes: VIDEO_MAX_BYTES + 1, attachmentId: 'big' }, settings, provider, 's1'), /512 MB/)
  assert.equal(count, 4)
})

test('Files preserves the provider prefix and never retries a 404 or 405 at another path', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const upload = createVideoStore(async function* () { yield Buffer.from('abcd') })
  for (const [prefix, status] of [['/tenant/v1', 404], ['/tenant', 405]]) {
    const paths = []
    globalThis.fetch = async (url, init) => {
      paths.push(url.pathname)
      await init.body.cancel()
      return new Response(null, { status })
    }
    const cfg = { ...settings, sseUrl: `https://relay.invalid${prefix}/responses` }
    await assert.rejects(upload(ref, cfg, provider, 's1'), new RegExp(`HTTP ${status}`))
    assert.deepEqual(paths, [`${prefix}/files`])
  }
})

test('video formats keep their extension and MIME at the configured Files endpoint', async t => {
  const original = globalThis.fetch
  t.after(() => { globalThis.fetch = original })
  const cfg = { ...settings, sseUrl: 'https://relay.invalid/tenant/responses' }
  const requests = []
  let reads = 0
  const upload = createVideoStore(async function* () { reads++; yield Buffer.from('abcd') })
  globalThis.fetch = async (url, init) => {
    assert.equal(url.origin, 'https://relay.invalid')
    assert.equal(init.redirect, 'error')
    const form = await new Response(init.body, { headers: init.headers }).formData()
    const file = form.get('file')
    assert.equal(await file.text(), 'abcd')
    requests.push([url.pathname, file.name, file.type])
    return Response.json({ id: 'file-' + requests.length })
  }
  for (const [ext, mime] of Object.entries({ mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
    mkv: 'video/x-matroska', m4v: 'video/x-m4v', avi: 'video/x-msvideo' })) {
    const name = `demo.${ext.toUpperCase()}`
    assert.equal(videoType(name), mime)
    assert.deepEqual(videoPaths([{ source: 'reference', appearance: 'file', ref: '@' + name }]), [name])
    await upload({ ...ref, name }, cfg, provider, 's1')
    assert.deepEqual(requests.at(-1), ['/tenant/files', 'video.' + ext, mime])
  }
  assert.equal(videoType('sample.mp4.zip'), undefined)
  assert.equal(reads, 6)
})

test('only direct user attachments are video inputs; mixed order and hosted tools survive both transports', async () => {
  let reads = 0
  const projection = { readVideo: async () => { reads++; return video }, resolvePath: () => '/local' }
  const options = { provider, model, messages: [{ role: 'user', id: 'm', content: [text, file, text, file] },
    { role: 'tool', toolCallId: 'f', content: [file] }, { role: 'user', source: { kind: 'context' }, content: [file] }] }
  const projected = await projectOptions(options, projection, settings)
  assert.equal(reads, 2)
  for (const transport of ['websocket', 'sse']) {
    const { body } = buildCreateBody({ verbosity: '', persistent: true, responsesLite: true }, projected, { transport })
    assert.equal(body.tools, undefined)
    assert.deepEqual(body.input[0], { type: 'additional_tools', role: 'developer',
      tools: [{ type: 'clock' }, { type: 'video_read', execution: 'server' }] })
    assert.deepEqual(body.input[1].content.map(p => p.type), ['input_text', video.type, 'input_text', video.type])
    assert.deepEqual(body.input[1].content[1], video)
    assert.match(body.input[2].output, /local/)
    assert.match(body.input[3].content[0].text, /local/)
    const standard = buildCreateBody({ verbosity: '', persistent: true, standardResponses: true }, projected, { transport }).body
    assert.deepEqual(standard.input[0].content.map(p => p.type), ['input_text', video.type, 'input_text', video.type])
    assert.deepEqual(standard.tools, [{ type: 'clock' }, { type: 'video_read', execution: 'server' }])
  }
  const title = await projectOptions({ ...options, purpose: 'session-title' }, projection, settings)
  const titleBody = buildCreateBody({ verbosity: '' }, title, { transport: 'sse' }).body
  assert.equal(titleBody.tools, undefined)
  assert.equal(titleBody.input.some(item => item.type === 'additional_tools'), false)
  assert.equal(reads, 2)
  assert.equal(options.messages[0].content[1], file)
})

test('the native sink keeps an unsupported video draft across a model switch without affecting other providers', async t => {
  const original = globalThis.fetch, current = { provider: 'other', model }
  const media = { name: ref.name, size: 4 }
  let reads = 0
  const sent = []
  const sendSession = async (...args) => { sent.push(args); return { kind: 'success' } }
  const controller = { sendSession, resolveDraftAttachments: () => [{ kind: 'file', file: media }] }
  const row = { provider, enabled: true, fast: 'disabled', transport: 'auto', remoteCompact: false, responsesLite: true, videoModels: { [model]: true } }
  globalThis.fetch = async () => { reads++; return Response.json({ providers: [row] }) }
  t.after(() => { globalThis.fetch = original })
  let restore
  registerVideoSubmit({ get: () => controller, effect(setup) { restore = setup() },
    modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => ({ current }) } }) },
  }, () => true, () => [row])
  const submit = () => controller.sendSession({ sessionId: 's' }, 'task', ['d'], 'queue', new AbortController().signal)
  assert.equal((await submit()).kind, 'success')
  assert.equal(reads, 0, 'other providers bypass the video validation endpoint')
  current.provider = provider
  current.model = 'unsupported'
  assert.equal((await submit()).kind, 'error')
  current.model = model
  assert.equal((await submit()).kind, 'success')
  assert.equal(sent.length, 2)
  current.provider = 'other'
  assert.equal((await submit()).kind, 'success', 'same draft follows the native channel after a switch')
  assert.equal(reads, 2)
  restore()
  assert.equal(controller.sendSession, sendSession)
})

test('workspace references are explicit, version-consistent and paged; playback supports byte ranges', async () => {
  const refs = [{ source: 'reference', appearance: 'file', ref: '@"a b.webm"' }]
  assert.deepEqual(videoPaths([...refs, { ...refs[0], ref: '@local.txt' }, { ...refs[0], ref: '@hidden.mp4', invalid: true }]), ['a b.webm'])
  let versionChange = false
  const ctx = { typert: { remotes: { get: () => ({ parameters: [{ wire: 'workspaceFileScopeId' }, { wire: 'path' }] }) } },
    remote: { workspaceFiles: { async readBytes(id, path, { range: { offset } }) {
    assert.equal(id, 's')
    assert.equal(path, 'a b.webm')
    return { ok: true, value: { offset, bytes: 2, eof: offset === 1, data: new Uint8Array([offset]),
      version: versionChange && offset ? 'second' : 'first' } }
  } } } }
  const read = () => readVideoReference(ctx, 's', 'a b.webm', new AbortController().signal)
  const result = await read()
  assert.equal(result.type, 'video/webm')
  assert.deepEqual([...new Uint8Array(await result.arrayBuffer())], [0, 1])
  versionChange = true
  await assert.rejects(read(), /read/)
  assert.deepEqual(byteRange('bytes=8-', 10), { start: 8, end: 9 })
  assert.deepEqual(byteRange('bytes=-3', 10), { start: 7, end: 9 })
  for (const range of ['bytes=10-', 'bytes=4-2', 'bytes=0-1,8-9', 'bytes=-0']) assert.equal(byteRange(range, 10), undefined)
  assert.equal(timeLabel(3692.8), '1:01:32')
})

test('WorkspaceLocation resolves local and remote video references once for all pages', async () => {
  const locations = []
  const signal = new AbortController().signal
  let wire = 'location', host = null, cwd = '/local/workspace/', denied = false
  const ctx = {
    typert: { remotes: { get(endpoint) {
      assert.equal(endpoint, 'workspaceFiles/readBytes')
      return { parameters: [{ wire: 'workspaceFileScopeId' }, { wire }] }
    } } },
    sessions: { binding(id) {
      assert.equal(id, 's')
      return { session: { executionWorkingDirectory: () => cwd, projections: { faceOf(key) {
        assert.equal(key, 'workingDirectoryHost')
        return { getSnapshot: () => host }
      } } } }
    } },
    remote: { workspaceFiles: { async readBytes(id, location, { range: { offset } }, passedSignal) {
      assert.equal(id, 's')
      assert.equal(passedSignal, signal)
      locations.push(location)
      if (denied) return { ok: false, error: { code: 'workspace-file/host-not-authorized' } }
      if (host) host = { id: 'changed-host' }
      return { ok: true, value: { offset, eof: offset === 1, data: new Uint8Array([offset]), version: 'v' } }
    } } },
  }
  const read = path => readVideoReference(ctx, 's', path, signal)
  for (const [reference, directory, executionHost, expected] of [
    ['./dir/a b.webm', cwd, null, { path: '/local/workspace/dir/a b.webm' }],
    ['dir/a b.webm', '/remote/workspace', { id: 'remote' }, { path: '/remote/workspace/dir/a b.webm', hostId: 'remote' }],
    ['/absolute/a b.webm', undefined, { id: 'remote' }, { path: '/absolute/a b.webm', hostId: 'remote' }],
    ['dir\\a b.webm', 'C:\\work\\', null, { path: 'C:\\work\\dir\\a b.webm' }],
    ['\\\\server\\share\\a b.webm', undefined, null, { path: '\\\\server\\share\\a b.webm' }],
  ]) {
    host = executionHost
    cwd = directory
    const file = await read(reference)
    assert.equal(file.name, 'a b.webm')
    assert.deepEqual(locations.splice(0), [expected, expected])
    assert.deepEqual([...new Uint8Array(await file.arrayBuffer())], [0, 1])
  }
  cwd = undefined
  await assert.rejects(read('relative.webm'), /unavailable/)
  assert.deepEqual(locations, [])
  denied = true
  await assert.rejects(read('/absolute.webm'), /host-not-authorized/)
  assert.deepEqual(locations.splice(0), [{ path: '/absolute.webm' }])
  host = { id: 'remote' }
  await assert.rejects(read('/absolute.webm'), /host-not-authorized/)
  assert.deepEqual(locations.splice(0), [{ path: '/absolute.webm', hostId: 'remote' }],
    'a rejected remote reference is never retried as local or with the legacy wire shape')
  wire = 'unknown'
  await assert.rejects(read('/absolute.webm'), /unavailable/)
  assert.deepEqual(locations, [])
})
