/** Unlocks the key file and signs, off the main thread because each takes most of a second. */
import { type Keystore, signUserOperation, unlock, type UserOperation } from '@pq-aragon/core'

export interface SignRequest {
  keystore: Keystore
  password: string
  operation: UserOperation
  chainId: number
}
export type SignResponse = { signed: UserOperation } | { error: string }

self.onmessage = async ({ data }: MessageEvent<SignRequest>) => {
  let response: SignResponse
  try {
    const key = await unlock(data.keystore, data.password)
    try {
      response = { signed: signUserOperation(data.operation, data.chainId, key) }
    } finally {
      key.destroy()
    }
  } catch (error) {
    response = { error: (error as Error).message }
  }
  self.postMessage(response)
}
