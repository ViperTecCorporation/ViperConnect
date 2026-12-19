const fs = require('node:fs')
const path = require('node:path')

// Server-only, reviewed against zapo-js 1.13.0 and 1.14.0 (identical comms/node sources). Do not silently carry this patch
// into another SDK release: its internal lifecycle must be reviewed again.
const marker = '// VIPER_ZAPO_TRANSPORT_GENERATION_V1'
const once = (source, before, after) => {
  if (source.split(before).length !== 2) throw new Error('zapo_transport_patch_source_mismatch')
  return source.replace(before, after)
}
function patchWaComms(input) {
  let source = input.replace(/\r\n/g, '\n')
  if (source.includes(marker)) {
    for (const proof of ['this.viperFrameContext = new ViperFrameContext()', 'viper_stale_transport_frame',
      'this.viperFrameContext.run(origin', 'origin.active = false', 'viperInboundReply &&',
      'viperDiscardPendingFrames()', 'if (!current()) return;', 'if (!isCurrentFrame()) return;']) {
      if (!source.includes(proof)) throw new Error('zapo_transport_patch_incomplete')
    }
    return source
  }
  if (source.includes('export class WaComms')) {
    source = `import { AsyncLocalStorage as ViperFrameContext } from 'node:async_hooks';\n${marker}\n${source}`
  } else {
    source = once(source, '"use strict";\n', `"use strict";\nconst { AsyncLocalStorage: ViperFrameContext } = require('node:async_hooks');\n${marker}\n`)
  }
  source = once(source, '        this.frameHandlerQueue = new ',
    '        this.viperFrameContext = new ViperFrameContext();\n        this.frameHandlerQueue = new ')
  source = once(source, '    async sendFrame(payload) {\n', `    async sendFrame(payload, viperInboundReply = false) {
        const origin = this.viperFrameContext.getStore();
        if (viperInboundReply && origin?.active && (origin.generation !== this.connectionGeneration || origin.session !== this.noiseSession)) {
            const error = new Error('viper_stale_transport_frame');
            error.code = 'VIPER_STALE_TRANSPORT_FRAME';
            throw error;
        }
`)
  source = once(source, '        this.noiseSession = null;\n        this.clearPendingFrames();',
    '        this.noiseSession = null;\n        this.viperDiscardPendingFrames();\n        this.clearPendingFrames();')
  source = once(source, '        this.connectionGeneration += 1;\n        discardedSession?.onSocketClosed',
    '        this.connectionGeneration += 1;\n        this.viperDiscardPendingFrames();\n        discardedSession?.onSocketClosed')
  source = once(source, '    clearPendingFrames() {\n', `    viperDiscardPendingFrames() {
        // Pinned BoundedTaskQueue layout. Settle only tasks not yet started;
        // keep its in-flight count and concurrency limit unchanged.
        const queue = this.frameHandlerQueue;
        while (queue.head < queue.queue.length) {
            const item = queue.queue[queue.head];
            queue.queue[queue.head++] = null;
            item.resolve(undefined);
        }
        queue.queue.length = 0;
        queue.head = 0;
    }
    clearPendingFrames() {
`)
  source = once(source, '            const frames = await session.pushWireChunk(payload);\n            this.routeDecodedFrames(frames);',
    '            const frames = await session.pushWireChunk(payload);\n            if (session !== this.noiseSession) return;\n            this.routeDecodedFrames(frames);')
  source = once(source, '    async onDecodedFrame(payload) {\n', `    async onDecodedFrame(payload) {
        const origin = this.viperFrameContext.getStore();
        const isCurrentFrame = () => !origin?.active || (origin.generation === this.connectionGeneration && origin.session === this.noiseSession);
        if (!isCurrentFrame()) return;
`)
  source = once(source, '            await this.stanzaHandler(frame);',
    '            if (!isCurrentFrame()) return;\n            await this.stanzaHandler(frame);')
  source = once(source, "            this.logger.error('failed to handle incoming frame', {",
    "            if (!isCurrentFrame()) return;\n            this.logger.error('failed to handle incoming frame', {")
  source = once(source, `    scheduleDecodedFrame(frame) {
        void this.frameHandlerQueue
            .enqueue(() => this.onDecodedFrame(frame))
            .catch((error) => {`, `    scheduleDecodedFrame(frame) {
        const origin = { generation: this.connectionGeneration, session: this.noiseSession, active: false };
        const current = () => origin.session !== null && origin.generation === this.connectionGeneration && origin.session === this.noiseSession;
        void this.frameHandlerQueue
            .enqueue(async () => {
                if (!current()) return;
                origin.active = true;
                try { return await this.viperFrameContext.run(origin, () => this.onDecodedFrame(frame)); }
                finally { origin.active = false; }
            })
            .catch((error) => {
            if (!current()) return;`)
  return source
}
function patchWaNodeTransport(input) {
  let source = input.replace(/\r\n/g, '\n')
  if (source.includes(marker)) {
    if (!source.includes('comms.sendFrame(frame, viperInboundReply)')) throw new Error('zapo_transport_patch_incomplete')
    return source
  }
  source = once(source, '        await comms.sendFrame(frame);', `        // Only replies belong to the inbound frame. A detached keepalive/query
        // or a new outbound message must not inherit an old frame's lifetime.
        const viperInboundReply = node.tag === 'ack' || node.tag === 'receipt' ||
            (node.tag === 'iq' && (node.attrs.type === 'result' || node.attrs.type === 'error'));
        await comms.sendFrame(frame, viperInboundReply);`)
  return `${marker}\n${source}`
}
function patchInstalledZapoTransport(root = process.cwd()) {
  const base = path.join(root, 'node_modules', 'zapo-js')
  if (!['1.13.0', '1.14.0'].includes(JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version)) {
    throw new Error('zapo_transport_patch_unsupported_version')
  }
  // Validate all four files before modifying any of them.
  const files = ['', 'esm'].flatMap(format => [
    ['WaComms.js', patchWaComms], ['node/WaNodeTransport.js', patchWaNodeTransport],
  ].map(([name, transform]) => {
    const file = path.join(base, 'dist', format, 'transport', name)
    const source = fs.readFileSync(file, 'utf8')
    return { file, source, patched: transform(source) }
  }))
  for (const { file, source, patched } of files) if (source !== patched) fs.writeFileSync(file, patched)
}
if (require.main === module) patchInstalledZapoTransport()
module.exports = { patchWaComms, patchWaNodeTransport, patchInstalledZapoTransport, marker }
