/**
 * Test helper for test/e2e.sh: keyfile.ts <seed> <name> <password> prints a key file.
 * It takes secrets as arguments, so it is only for seeds that are public anyway.
 */
import { encryptSeed, fromHex } from '../src/index.ts'

const [seed, name, password] = process.argv.slice(2)
console.log(JSON.stringify(await encryptSeed(fromHex(seed), name, password)))
