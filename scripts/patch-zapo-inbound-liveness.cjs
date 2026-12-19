const fs = require('node:fs')
const path = require('node:path')

// Reviewed against the CJS/ESM artifacts of zapo-js 1.13.0 and 1.14.0 after the Viper
// generation patch. Responses to local IQs must not wait behind handlers which
// themselves await those responses. Other stanzas retain the original pipeline.
const marker = '// VIPER_ZAPO_INBOUND_LIVENESS_V2'
const legacyMarker = '// VIPER_ZAPO_INBOUND_LIVENESS_V1'
const generationMarker = '// VIPER_ZAPO_TRANSPORT_GENERATION_V1'
const once = (source, before, after) => {
  if (source.split(before).length !== 2) throw new Error('zapo_inbound_liveness_patch_source_mismatch')
  return source.replace(before, after)
}
const between = (source, begin, end, replacement) => {
  if (source.split(begin).length !== 2 || source.split(end).length !== 2) throw new Error('zapo_inbound_liveness_patch_source_mismatch')
  const start = source.indexOf(begin), finish = source.indexOf(end, start + begin.length)
  if (finish < 0) throw new Error('zapo_inbound_liveness_patch_source_mismatch')
  return source.slice(0, start) + replacement + source.slice(finish)
}
const checked = (input, proof) => {
  const source = input.replace(/\r\n/g, '\n')
  if (!source.includes(marker)) return undefined
  for (const text of proof) if (!source.includes(text)) throw new Error('zapo_inbound_liveness_patch_incomplete')
  return source
}
const commsProof = [generationMarker, 'this.viperDecodeQueue = new ', 'this.viperPriorityFrameHandler',
  'this.viperDecodeQueue.inFlight()', 'this.viperDiscardDecodedFrames?.()', 'this.viperFrameContext.run(origin']
const transportProof = [generationMarker, 'this.viperDecodedFrames = new WeakMap()', 'maxOutputLength: VIPER_DECODE_MAX_OUTPUT_BYTES',
  'viperProbePendingIq(frame, current)', 'this.viperResolvePendingIq(node)', 'this.viperDecodedBytes + decodedBytes <= VIPER_DECODE_CACHE_BYTES']
const legacyFactoryCallback = `    nodeTransport.viperResolvePendingIq = (node) => node.tag === 'iq'
        && (node.attrs.type === 'result' || node.attrs.type === 'error')
        && nodeOrchestrator.tryResolvePending(node);`
const factoryCallback = `    nodeTransport.viperResolvePendingIq = (node) => {
        // Filters own the original pre-dispatch ordering. Do not bypass an
        // installed extension, including a filter which intentionally drops IQ.
        // incomingNode is initialized before any socket/frame can invoke this.
        if (!Array.isArray(incomingNode.stanzaFilters) || incomingNode.stanzaFilters.length > 0) return false;
        return node.tag === 'iq' && (node.attrs.type === 'result' || node.attrs.type === 'error')
            && nodeOrchestrator.tryResolvePending(node);
    };`
const factoryProof = ['nodeTransport.viperResolvePendingIq = (node) => {',
  'Array.isArray(incomingNode.stanzaFilters)', 'incomingNode.stanzaFilters.length > 0', 'nodeOrchestrator.tryResolvePending(node)']

/** Upgrade only the reviewed intermediate V1, never treat a marker as proof. */
function upgradeLegacy(input, kind) {
  let source = input.replace(/\r\n/g, '\n')
  if (!source.includes(legacyMarker)) return undefined
  if (kind !== 'factory' && !source.includes(generationMarker)) throw new Error('zapo_inbound_liveness_requires_generation_patch')
  const proof = kind === 'comms' ? commsProof : kind === 'transport' ? transportProof : [legacyFactoryCallback]
  for (const text of proof) if (!source.includes(text)) throw new Error('zapo_inbound_liveness_patch_incomplete')
  if (kind === 'comms') {
    const prefix = source.includes('new BoundedTaskQueue_1.BoundedTaskQueue(') ? 'BoundedTaskQueue_1.' : ''
    source = once(source, `            failed(new ${prefix}BoundedTaskQueueFullError());\n            return;`,
      `            void Promise.resolve().then(() => failed(new ${prefix}BoundedTaskQueueFullError()));\n            return;`)
  } else if (kind === 'transport') {
    source = once(source, '        if (comms) {\n            comms.viperPriorityFrameHandler =',
      "        if (comms && typeof this.viperResolvePendingIq === 'function') {\n            comms.viperPriorityFrameHandler =")
  } else {
    source = once(source, legacyFactoryCallback, factoryCallback)
  }
  return once(source, legacyMarker, marker)
}

function patchWaComms(input) {
  const done = checked(input, [...commsProof, 'void Promise.resolve().then(() => failed(new '])
  if (done) return done
  const upgraded = upgradeLegacy(input, 'comms')
  if (upgraded) return upgraded
  let source = input.replace(/\r\n/g, '\n')
  if (!source.includes(generationMarker)) throw new Error('zapo_inbound_liveness_requires_generation_patch')
  source = once(source,
    '        this.frameHandlerQueue = new BoundedTaskQueue_1.BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, WA_FRAME_HANDLER_MAX_CONCURRENCY);',
    '        this.frameHandlerQueue = new BoundedTaskQueue_1.BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, WA_FRAME_HANDLER_MAX_CONCURRENCY);\n        this.viperDecodeQueue = new BoundedTaskQueue_1.BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, 1);\n        this.viperPriorityFrameHandler = null;\n        this.viperDiscardDecodedFrames = null;')
  // The ESM artifact uses the same body but an unqualified imported queue.
  return finishWaComms(source)
}

function finishWaComms(source) {
  source = between(source, '    viperDiscardPendingFrames() {\n', '    clearPendingFrames() {\n', `    viperDiscardPendingFrames() {
        // Settle only pending work; never reset an active count or manufacture
        // a new queue while old handlers/decoders are still running.
        for (const queue of [this.frameHandlerQueue, this.viperDecodeQueue]) {
            while (queue.head < queue.queue.length) {
                const item = queue.queue[queue.head];
                queue.queue[queue.head++] = null;
                item.resolve(undefined);
            }
            queue.queue.length = 0;
            queue.head = 0;
        }
        this.viperDiscardDecodedFrames?.();
    }
`)
  const queueName = source.includes('new BoundedTaskQueue_1.BoundedTaskQueue(') ? 'BoundedTaskQueue_1.' : ''
  source = between(source, '    scheduleDecodedFrame(frame) {\n', '    scheduleReconnect() {\n', `    scheduleDecodedFrame(frame) {
        const origin = { generation: this.connectionGeneration, session: this.noiseSession, active: false };
        const current = () => origin.session !== null && origin.generation === this.connectionGeneration && origin.session === this.noiseSession;
        const failed = (error) => {
            if (!current()) return;
            if (error instanceof ${queueName}BoundedTaskQueueFullError) {
                if (this.resumeInFlight) {
                    this.logger.trace('frame handler queue is full, resume already in flight');
                    return;
                }
                this.logger.warn('frame handler queue is full, resuming socket to preserve bounds', {
                    pending: this.frameHandlerQueue.pending() + this.viperDecodeQueue.pending(),
                    inFlight: this.frameHandlerQueue.inFlight() + this.viperDecodeQueue.inFlight()
                });
                void this.closeSocketAndResume();
                return;
            }
            this.logger.error('failed to enqueue decoded frame handler', {
                message: ${queueName ? '(0, primitives_1.toError)(error)' : 'toError(error)'}.message
            });
        };
        const enqueueBusiness = () => {
            if (!current()) return;
            void this.frameHandlerQueue.enqueue(async () => {
                if (!current()) return;
                origin.active = true;
                try { return await this.viperFrameContext.run(origin, () => this.onDecodedFrame(frame)); }
                finally { origin.active = false; }
            }).catch(failed);
        };
        // One shared waiting budget, not another 4096-message allowance.
        // The active decoder reserves its possible transfer to business.
        if (this.frameHandlerQueue.pending() + this.viperDecodeQueue.pending() + this.viperDecodeQueue.inFlight() >= WA_FRAME_HANDLER_QUEUE_MAX_SIZE) {
            void Promise.resolve().then(() => failed(new ${queueName}BoundedTaskQueueFullError()));
            return;
        }
        // A custom frame inflater is an extension point. Preserve its original
        // ordering and errors rather than interpreting its input as a stanza.
        if (!this.viperPriorityFrameHandler || this.inflateFrame) {
            enqueueBusiness();
            return;
        }
        void this.viperDecodeQueue.enqueue(async () => {
            if (!current()) return;
            try {
                const consumed = await this.viperPriorityFrameHandler(frame, current);
                if (!current() || consumed) return;
            } catch {
                // Dispatch normally: existing decode errors and listeners still
                // own error reporting; classification never swallows a stanza.
            }
            enqueueBusiness();
        }).catch(failed);
    }
`)
  return `${marker}\n${source}`
}

function patchWaCommsAny(input) {
  if (!input.includes('export class WaComms')) return patchWaComms(input)
  const done = checked(input, [...commsProof, 'void Promise.resolve().then(() => failed(new '])
  if (done) return done
  const upgraded = upgradeLegacy(input, 'comms')
  if (upgraded) return upgraded
  let source = input.replace(/\r\n/g, '\n')
  if (!source.includes(generationMarker)) throw new Error('zapo_inbound_liveness_requires_generation_patch')
  source = once(source,
    '        this.frameHandlerQueue = new BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, WA_FRAME_HANDLER_MAX_CONCURRENCY);',
    '        this.frameHandlerQueue = new BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, WA_FRAME_HANDLER_MAX_CONCURRENCY);\n        this.viperDecodeQueue = new BoundedTaskQueue(WA_FRAME_HANDLER_QUEUE_MAX_SIZE, 1);\n        this.viperPriorityFrameHandler = null;\n        this.viperDiscardDecodedFrames = null;')
  return finishWaComms(source)
}

function patchWaNodeTransport(input) {
  const done = checked(input, [...transportProof, "if (comms && typeof this.viperResolvePendingIq === 'function')"])
  if (done) return done
  const upgraded = upgradeLegacy(input, 'transport')
  if (upgraded) return upgraded
  let source = input.replace(/\r\n/g, '\n')
  if (!source.includes(generationMarker)) throw new Error('zapo_inbound_liveness_requires_generation_patch')
  const esm = source.includes('export class WaNodeTransport')
  const decode = esm ? 'decodeBinaryNodeStanza' : '(0, binary_1.decodeBinaryNodeStanza)'
  const toError = esm ? 'toError' : '(0, primitives_1.toError)'
  const formatXml = esm ? 'formatBinaryNodeAsXml' : '(0, xml_1.formatBinaryNodeAsXml)'
  const prelude = esm
    ? `import { promisify as viperPromisify } from 'node:util';\nimport { unzip as viperUnzip, inflateRaw as viperInflateRaw } from 'node:zlib';\n`
    : `const { promisify: viperPromisify } = require('node:util');\nconst { unzip: viperUnzip, inflateRaw: viperInflateRaw } = require('node:zlib');\n`
  const additions = `${marker}\n${prelude}const viperUnzipAsync = viperPromisify(viperUnzip);\nconst viperInflateRawAsync = viperPromisify(viperInflateRaw);\nconst VIPER_DECODE_MAX_INPUT_BYTES = 256 * 1024;\nconst VIPER_DECODE_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;\nconst VIPER_DECODE_CACHE_BYTES = 8 * 1024 * 1024;\n`
  source = esm ? additions + source : once(source, '"use strict";\n', '"use strict";\n' + additions)
  source = once(source, '        this.comms = null;\n', `        this.comms = null;
        this.viperDecodedFrames = new WeakMap();
        this.viperDecodedBytes = 0;
        this.viperResolvePendingIq = null;
`)
  source = once(source, '    bindComms(comms) {\n        this.comms = comms;', `    bindComms(comms) {
        if (this.comms !== comms) {
            if (this.comms) {
                this.comms.viperPriorityFrameHandler = null;
                this.comms.viperDiscardDecodedFrames = null;
            }
            this.viperResetDecodedFrames();
        }
        this.comms = comms;
        if (comms && typeof this.viperResolvePendingIq === 'function') {
            comms.viperPriorityFrameHandler = (frame, current) => this.viperProbePendingIq(frame, () => this.comms === comms && current());
            comms.viperDiscardDecodedFrames = () => { if (this.comms === comms) this.viperResetDecodedFrames(); };
        }`)
  source = once(source, '    async dispatchIncomingFrame(frame, onNode) {\n', `    viperResetDecodedFrames() {
        this.viperDecodedFrames = new WeakMap();
        this.viperDecodedBytes = 0;
    }
    async viperProbePendingIq(frame, current) {
        if (!current() || typeof this.viperResolvePendingIq !== 'function' || !(frame instanceof Uint8Array) || frame.byteLength === 0 || frame.byteLength > VIPER_DECODE_MAX_INPUT_BYTES) return false;
        let stanza = frame;
        if ((frame[0] & 0x02) !== 0) {
            // Bounded decompression outside the business pool. Budget failures
            // fall back to the original SDK decoder; no legitimate frame is
            // rejected because it exceeds this optional fast-path envelope.
            let inflated;
            try { inflated = await viperUnzipAsync(frame.subarray(1), { maxOutputLength: VIPER_DECODE_MAX_OUTPUT_BYTES }); }
            catch {
                try { inflated = await viperInflateRawAsync(frame.subarray(1), { maxOutputLength: VIPER_DECODE_MAX_OUTPUT_BYTES }); }
                catch { return false; }
            }
            if (!current()) return false;
            stanza = new Uint8Array(inflated.byteLength + 1);
            stanza[0] = frame[0] & ~0x02;
            stanza.set(inflated, 1);
        }
        if (!current()) return false;
        const decodedBytes = stanza.byteLength;
        let node, error;
        try { node = await ${decode}(stanza); }
        catch (caught) { error = ${toError}(caught); }
        if (!current()) return false;
        if (node && node.tag === 'iq' && (node.attrs.type === 'result' || node.attrs.type === 'error') && this.viperResolvePendingIq(node)) {
            // The resolver consumed this response exactly once. Observer
            // exceptions must not dispatch/resolve it a second time.
            try {
                this.emit('frame_in', frame);
                this.emit('node_in', node, frame);
                this.logger.trace('node transport node in', { tag: node.tag, id: node.attrs.id, type: node.attrs.type,
                    xml: this.shouldIncludeTraceXml() ? ${formatXml}(node) : undefined });
            } catch (observerError) {
                this.logger.warn('pending IQ observer failed', { message: ${toError}(observerError).message });
            }
            return true;
        }
        // Keep probes available when the cache is full, otherwise a message
        // backlog could again starve its own IQ replies. Only this bounded
        // cache-full fallback may decode the frame twice.
        if (this.viperDecodedBytes + decodedBytes <= VIPER_DECODE_CACHE_BYTES) {
            this.viperDecodedFrames.set(frame, { node, error, bytes: decodedBytes });
            this.viperDecodedBytes += decodedBytes;
        }
        return false;
    }
    async dispatchIncomingFrame(frame, onNode) {
`)
  source = once(source, `            node = await ${decode}(frame);`, `            const decoded = this.viperDecodedFrames.get(frame);
            if (decoded) {
                this.viperDecodedFrames.delete(frame);
                this.viperDecodedBytes = Math.max(0, this.viperDecodedBytes - decoded.bytes);
                if (decoded.error) throw decoded.error;
                node = decoded.node;
            } else {
                node = await ${decode}(frame);
            }`)
  return source
}

function patchWaClientFactory(input) {
  const done = checked(input, factoryProof)
  if (done) return done
  const upgraded = upgradeLegacy(input, 'factory')
  if (upgraded) return upgraded
  let source = input.replace(/\r\n/g, '\n')
  const before = source.includes('new WaKeepAlive_1.WaKeepAlive(')
    ? '    const keepAlive = new WaKeepAlive_1.WaKeepAlive({' : '    const keepAlive = new WaKeepAlive({'
  source = once(source, before, `${factoryCallback}
${before}`)
  return `${marker}\n${source}`
}

function patchInstalledZapoInboundLiveness(root = process.cwd()) {
  const base = path.join(root, 'node_modules', 'zapo-js')
  if (!['1.13.0', '1.14.0'].includes(JSON.parse(fs.readFileSync(path.join(base, 'package.json'), 'utf8')).version)) {
    throw new Error('zapo_inbound_liveness_patch_unsupported_version')
  }
  // Preflight both distributions before writing a single file.
  const files = ['', 'esm'].flatMap(format => [
    ['transport/WaComms.js', patchWaCommsAny],
    ['transport/node/WaNodeTransport.js', patchWaNodeTransport],
    ['client/WaClientFactory.js', patchWaClientFactory],
  ].map(([name, transform]) => {
    const file = path.join(base, 'dist', format, name), source = fs.readFileSync(file, 'utf8')
    return { file, source, patched: transform(source) }
  }))
  for (const { file, source, patched } of files) if (source !== patched) fs.writeFileSync(file, patched)
}

if (require.main === module) patchInstalledZapoInboundLiveness()
module.exports = { marker, legacyMarker, patchWaComms: patchWaCommsAny, patchWaNodeTransport, patchWaClientFactory, patchInstalledZapoInboundLiveness }
