/**
 * A promise that gives up after `ms` (0 or less: never). The work behind it is not cancelled (a
 * native call keeps running on its worker); the caller just stops waiting. No React Native import:
 * the tests run it under Node.js.
 */
export function withTimeout<T>(p: Promise<T>, ms: number, fail: () => Error): Promise<T> {
  if (!(ms > 0)) return p;
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(fail()), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}
