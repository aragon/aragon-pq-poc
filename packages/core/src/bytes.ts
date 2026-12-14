export function toHex(bytes: Uint8Array): `0x${string}` {
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^0x([0-9a-f]{2})*$/i.test(hex)) throw new Error('not a 0x-prefixed hex string')
  const bytes = new Uint8Array((hex.length - 2) / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 + 2 * i, 4 + 2 * i), 16)
  return bytes
}
