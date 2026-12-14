"""Drives `pq key` in a pseudo-terminal. Run by key.test.ts, with a scratch folder as argument."""
import json, os, pty, re, select, signal, sys, time

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..")
PQ = os.path.join(ROOT, "scripts", "pq")
ENTER, LEAVE = "\x1b[?1049h", "\x1b[?1049l"
PASSWORD = "pseudo terminal password"
PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow"  # a BIP-39 test vector


class Session:
    def __init__(self, *args):
        self.output, self.read = "", 0
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execv(PQ, [PQ, *args])

    def expect(self, text, timeout=30):
        """Waits for `text` after what was already matched, and returns what came before it."""
        end = time.time() + timeout
        while text not in self.output[self.read:]:
            assert time.time() < end, f"timed out waiting for {text!r}, got {self.output!r}"
            if select.select([self.fd], [], [], 0.2)[0]:
                self.output += os.read(self.fd, 65536).decode()
        at = self.output.index(text, self.read)
        before, self.read = self.output[self.read:at], at + len(text)
        return before

    def type(self, text):
        time.sleep(0.05)
        os.write(self.fd, text.encode())

    def finish(self):
        while True:
            try:
                data = os.read(self.fd, 65536)
            except OSError:
                break
            if not data:
                break
            self.output += data.decode()
        return os.waitstatus_to_exitcode(os.waitpid(self.pid, 0)[1])

    def public(self):
        """What remains on the normal screen and in the scrollback."""
        return re.sub(re.escape(ENTER) + ".*?" + re.escape(LEAVE), "", self.output, flags=re.S)


def type_password(s):
    s.expect("Password: ")
    s.type("wrong" + "\x7f" * 5 + PASSWORD + "\r")  # with corrections
    s.expect("Repeat it: ")
    s.type(PASSWORD + "\r")


def type_phrase(s):
    s.expect("Word 1: ")
    s.type(PHRASE + "\r")
    s.expect("Word 13: ")
    s.type("\r")


def check_public(s):
    public = s.public()
    assert ENTER in s.output and ENTER not in public, "the private screen was not closed"
    assert PASSWORD not in s.output, "the password was echoed"
    assert "legal" not in public and "winner" not in public, "the phrase is on the normal screen"


def load(path):
    with open(path) as f:
        return json.load(f)


path = os.path.join(sys.argv[1], "pty.keystore.json")

s = Session("key", "new", path)
type_phrase(s)
s.expect("Type yes: ")
s.type("yes\r")
type_password(s)
assert s.finish() == 0, s.output
check_public(s)
assert load(path)["publicKey"] in s.public()

# Interrupted while the phrase is on screen: no key file, and the screen is wiped.
other = os.path.join(sys.argv[1], "pty2.keystore.json")
for interrupt in ("\x03", signal.SIGHUP):
    s = Session("key", "new", other)
    s.expect("Word 1: ")
    s.type(PHRASE + "\r")
    s.expect("Word 13: ")
    time.sleep(0.1)
    if isinstance(interrupt, str):
        s.type(interrupt)
    else:
        os.kill(s.pid, interrupt)
    assert s.finish() == 1, s.output
    check_public(s)
    assert not os.path.exists(other)
