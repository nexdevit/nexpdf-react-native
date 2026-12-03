// What src/ needs from 'react-native' when it runs under Node.js for the tests: the NexPdf native
// module is invoke_host.py over libnexpdf_ffi (NEXPDF_FFI_LIB), the same nexpdf_invoke JSON calls
// as on iOS and Android, one at a time and in order. Native events (the TSA requests) arrive as
// lines {"event":…} and go to the NativeEventEmitter listeners.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

let host = null;
const waiting = [];
const listeners = new Map();

function start() {
  const lib = process.env.NEXPDF_FFI_LIB;
  if (!lib) throw new Error('set NEXPDF_FFI_LIB to libnexpdf_ffi.dylib / .so');
  host = spawn('python3', ['-I', new URL('./invoke_host.py', import.meta.url).pathname, lib], { stdio: ['pipe', 'pipe', 'inherit'] });
  createInterface({ input: host.stdout }).on('line', (line) => {
    if (line.startsWith('{"event"')) {
      const { event, ...body } = JSON.parse(line);
      for (const fn of listeners.get(event) ?? []) fn(body);
      return;
    }
    waiting.shift()?.resolve(line);
  });
  host.on('exit', (code) => {
    for (const w of waiting.splice(0)) w.reject(new Error(`native host exited (${code})`));
    host = null;
  });
}

function send(line, reply = true) {
  if (!host) start();
  if (!reply) {
    host.stdin.write(line + '\n');
    return Promise.resolve(true);
  }
  return new Promise((resolve, reject) => {
    waiting.push({ resolve, reject });
    host.stdin.write(line + '\n');
  });
}

export const NativeModules = {
  NexPdf: {
    // JSON.stringify never leaves a raw newline in its output: one request is one line.
    invoke(requestJson) {
      return send(requestJson);
    },
    async setTsaEnabled(enabled, timeoutMs) {
      await send(JSON.stringify({ tsa_enabled: enabled, timeout_ms: timeoutMs }));
      return true;
    },
    // Not queued behind the waiting call: the host reads it on its own thread (like methodQueue).
    resolveTsa(id, response, error) {
      return send(JSON.stringify({ resolve_tsa: id, response, error }), false);
    },
  },
};

/** Ends the native host (tests call it when done). */
export function shutdownNative() {
  host?.stdin.end();
}

export const Platform = { OS: 'ios', select: (o) => o.ios ?? o.default };
export class NativeEventEmitter {
  addListener(event, fn) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(fn);
    return { remove: () => listeners.get(event)?.delete(fn) };
  }
}
