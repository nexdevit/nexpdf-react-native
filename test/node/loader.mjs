// node --import ./test/node/loader.mjs: 'react-native' is test/node/react-native.mjs and the
// extension-less relative imports of src/ resolve to .ts, as Metro does.
import { registerHooks } from 'node:module';

const stub = new URL('./react-native.mjs', import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'react-native') return { url: stub, shortCircuit: true };
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
      return next(`${specifier}.ts`, context);
    }
    return next(specifier, context);
  },
});
