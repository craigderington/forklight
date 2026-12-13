"""PTY transport only. The supplied argv must always launch the bubblewrap sandbox."""
import base64
import errno
import fcntl
import json
import os
import resource
import selectors
import signal
import struct
import sys
import termios


def emit(message):
    print(json.dumps(message), flush=True)


def main():
    # Read exactly the first line: buffered readline could swallow a following resize/input message.
    config_line = b''
    while not config_line.endswith(b'\n'):
        byte = os.read(sys.stdin.fileno(), 1)
        if not byte:
            return
        config_line += byte
    config = json.loads(config_line)
    master, slave = os.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', config['rows'], config['cols'], 0, 0))
    pid = os.fork()
    if pid == 0:
        os.close(master)
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
        for fd in (0, 1, 2):
            os.dup2(slave, fd)
        if slave > 2:
            os.close(slave)
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_FSIZE, (64 * 1024 * 1024, 64 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_NOFILE, (256, 256))
        # RLIMIT_NPROC is accounted per real UID across the host; allow sandbox headroom above current user threads.
        uid = os.getuid()
        current_tasks = 0
        try:
            for entry in os.scandir('/proc'):
                if not entry.name.isdigit():
                    continue
                try:
                    if os.stat(entry.path).st_uid == uid:
                        current_tasks += len(os.listdir(os.path.join(entry.path, 'task')))
                except OSError:
                    pass
        except OSError:
            pass
        soft_nproc, hard_nproc = resource.getrlimit(resource.RLIMIT_NPROC)
        target_nproc = max(512, current_tasks + 256)
        if hard_nproc != resource.RLIM_INFINITY:
            target_nproc = min(target_nproc, hard_nproc)
        if soft_nproc == resource.RLIM_INFINITY or target_nproc < soft_nproc:
            resource.setrlimit(resource.RLIMIT_NPROC, (target_nproc, target_nproc))
        os.execvp(config['argv'][0], config['argv'])
    os.close(slave)
    selector = selectors.DefaultSelector()
    selector.register(master, selectors.EVENT_READ, 'terminal')
    selector.register(sys.stdin.fileno(), selectors.EVENT_READ, 'control')
    pending = b''

    def stop(*_):
        try:
            os.killpg(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        while True:
            for key, _ in selector.select(timeout=0.1):
                if key.data == 'terminal':
                    try:
                        chunk = os.read(master, 8192)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        chunk = b''
                    if chunk:
                        emit({'type': 'terminal', 'data': base64.b64encode(chunk).decode()})
                    else:
                        selector.unregister(master)
                else:
                    chunk = os.read(sys.stdin.fileno(), 65536)
                    if not chunk:
                        stop()
                        return
                    pending += chunk
                    while b'\n' in pending:
                        line, pending = pending.split(b'\n', 1)
                        message = json.loads(line)
                        if message['type'] == 'input':
                            data = base64.b64decode(message['data'])
                            while data:
                                count = os.write(master, data)
                                data = data[count:]
                        elif message['type'] == 'resize':
                            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', message['rows'], message['cols'], 0, 0))
                        elif message['type'] == 'stop':
                            stop()
            child, status = os.waitpid(pid, os.WNOHANG)
            if child:
                # Drain the PTY after exit; output and trace have independent delivery timing.
                os.set_blocking(master, False)
                while True:
                    try:
                        chunk = os.read(master, 8192)
                        if not chunk:
                            break
                        emit({'type': 'terminal', 'data': base64.b64encode(chunk).decode()})
                    except OSError:
                        break
                emit({'type': 'exit', 'code': os.waitstatus_to_exitcode(status)})
                return
    finally:
        stop()
        os.close(master)


if __name__ == '__main__':
    main()
