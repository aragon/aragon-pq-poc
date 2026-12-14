/** Terminal input and output. Commands take this interface, so tests can script the conversation. */
import { createInterface } from 'node:readline/promises'

export interface Terminal {
  /** Normal output. Never pass it a secret. */
  print(text: string): void
  ask(question: string): Promise<string>
  /** Doesn't echo what is typed. */
  askHidden(question: string): Promise<string>
  /**
   * Runs `body` on a separate screen that is wiped afterwards, so nothing shown or typed there stays
   * in the scrollback.
   */
  onPrivateScreen<T>(body: () => Promise<T>): Promise<T>
}

export class CancelledError extends Error {
  constructor() {
    super('cancelled')
  }
}

const CLEAR = '\x1b[2J\x1b[H'
const ENTER_PRIVATE_SCREEN = '\x1b[?1049h' + CLEAR
const LEAVE_PRIVATE_SCREEN = CLEAR + '\x1b[?1049l'

export function realTerminal(): Terminal {
  const { stdin, stdout } = process
  const requireTty = () => {
    // Secrets piped in or out would end up in shell history, logs or files.
    if (!stdin.isTTY || !stdout.isTTY) throw new Error('this command needs an interactive terminal')
  }

  return {
    print: (text) => void stdout.write(text + '\n'),

    async ask(question) {
      requireTty()
      const rl = createInterface({ input: stdin, output: stdout, historySize: 0 })
      const closed = new Promise<never>((_, reject) => rl.once('close', () => reject(new CancelledError())))
      rl.once('SIGINT', () => rl.close())
      try {
        return (await Promise.race([rl.question(question), closed])).trim()
      } finally {
        closed.catch(() => {})
        rl.close()
      }
    },

    async askHidden(question) {
      requireTty()
      stdout.write(question)
      stdin.setRawMode(true)
      stdin.setEncoding('utf8')
      stdin.resume()
      try {
        return await new Promise<string>((resolve, reject) => {
          let typed: string[] = []
          const done = (finish: () => void) => {
            stdin.off('data', onData)
            finish()
          }
          const onData = (chunk: string) => {
            if (chunk.startsWith('\x1b')) return // arrow keys and the like
            for (const char of chunk) {
              if (char === '\r' || char === '\n') return done(() => resolve(typed.join('')))
              if (char === '\x03' || char === '\x04') return done(() => reject(new CancelledError()))
              if (char === '\x7f' || char === '\b') typed.pop()
              else if (char === '\x15') typed = [] // Ctrl-U
              else if (char >= ' ') typed.push(char)
            }
          }
          stdin.on('data', onData)
        })
      } finally {
        stdin.setRawMode(false)
        stdin.pause()
        stdout.write('\n')
      }
    },

    async onPrivateScreen(body) {
      requireTty()
      stdout.write(ENTER_PRIVATE_SCREEN)
      // Also when killed halfway, e.g. by closing the terminal.
      const leave = () => void stdout.write(LEAVE_PRIVATE_SCREEN)
      const terminate = () => process.exit(1) // runs `leave`
      process.once('exit', leave)
      process.once('SIGTERM', terminate)
      process.once('SIGHUP', terminate)
      try {
        return await body()
      } finally {
        process.off('exit', leave)
        process.off('SIGTERM', terminate)
        process.off('SIGHUP', terminate)
        leave()
      }
    },
  }
}
