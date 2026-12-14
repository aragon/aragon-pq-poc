"""Runs a command in a pseudo-terminal, confirms its questions and types the test password.

    answer.py <password> <command...>

Prints what the command printed and exits with its status. The `pq` tool only takes confirmations and
passwords from a terminal, so the end-to-end test needs one."""
import os, pty, select, sys, time

password, command = sys.argv[1], sys.argv[2:]
ANSWERS = {"Type yes: ": "yes", 'Password of your PQ key "': password}

pid, fd = pty.fork()
if pid == 0:
    os.execvp(command[0], command)

output, answered, deadline = b"", 0, time.time() + 300
while time.time() < deadline:
    if select.select([fd], [], [], 0.2)[0]:
        try:
            data = os.read(fd, 65536)
        except OSError:  # Linux reports a closed terminal as an error
            break
        if not data:
            break
        output += data
        continue
    pending = output[answered:].decode(errors="replace")
    for question, answer in ANSWERS.items():
        if question in pending and pending.rstrip("\x1b[0123456789;GJK ").endswith(":"):
            answered = len(output)
            os.write(fd, answer.encode() + b"\r")
            break
else:
    os.kill(pid, 9)
    print("timed out", file=sys.stderr)

text = output.decode(errors="replace").replace("\r\n", "\n")
if password in text:
    sys.exit("the password was echoed")
sys.stdout.write(text)
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) & 0xFF)
