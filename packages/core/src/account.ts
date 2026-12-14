import { concatHex, encodeAbiParameters, encodeFunctionData, getContractAddress, parseAbi } from 'viem'
import config from '../../../config/pq-account.json' with { type: 'json' }
import { toHex } from './bytes.ts'

const abi = parseAbi(['function initialize(bytes32 publicKey)'])

/**
 * The address of the PQ account that `publicKey` controls, computed offline. It is the same on every
 * network, because the factory is deployed deterministically.
 *
 * The constants come from config/pq-account.json. `forge test` fails if they don't match the contracts.
 */
export function accountAddress(publicKey: Uint8Array): `0x${string}` {
  const initialize = encodeFunctionData({ abi, functionName: 'initialize', args: [toHex(publicKey)] })
  return getContractAddress({
    opcode: 'CREATE2',
    from: config.accountFactory as `0x${string}`,
    salt: `0x${'00'.repeat(32)}`,
    bytecode: concatHex([
      config.proxyCreationCode as `0x${string}`,
      encodeAbiParameters(
        [{ type: 'address' }, { type: 'bytes' }],
        [config.accountImplementation as `0x${string}`, initialize],
      ),
    ]),
  })
}
