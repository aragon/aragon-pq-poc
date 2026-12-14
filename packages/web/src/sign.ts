import type { SignRequest, SignResponse } from './worker.ts'

/** Each signature gets a fresh worker, so its memory, with the key in it, goes away afterwards. */
export function signInWorker(request: SignRequest) {
  const worker = new Worker(new URL('worker.js', import.meta.url), { type: 'module' })
  return new Promise<Extract<SignResponse, { signed: unknown }>['signed']>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<SignResponse>) =>
      'signed' in data ? resolve(data.signed) : reject(new Error(data.error))
    worker.onerror = () => reject(new Error("the signing worker didn't start"))
    worker.postMessage(request)
  }).finally(() => worker.terminate())
}
