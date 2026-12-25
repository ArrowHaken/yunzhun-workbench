"""One read-only IMAP batch into a private local spool. No scheduler or parser."""

import base64
import fcntl
import hashlib
import imaplib
import json
import os
import re
import secrets
import ssl
import stat
import sys
import unicodedata
from contextlib import contextmanager
from email import policy
from email.parser import BytesHeaderParser


MAX_BYTES = 24 * 1024 * 1024
BATCH = 20
MAX_UID = 2**32 - 1
GENERAL = {
    'inbox', 'all', 'all mail', 'all messages', 'archive', 'archives', 'drafts',
    'junk', 'spam', 'trash', 'sent', 'sent mail', 'sent items', 'deleted items',
    '收件箱', '全部邮件', '所有邮件', '已发送', '垃圾邮件', '垃圾箱', '草稿箱', '已删除', '归档',
}
ADDRESS = re.compile(r"[a-z0-9!#$&'+/=?^_`{|}~-]+(?:\.[a-z0-9!#$&'+/=?^_`{|}~-]+)*"
                     r'@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+', re.ASCII | re.I)


def mailbox(name):
    normalized = unicodedata.normalize('NFKC', name).casefold()
    if (normalized.strip(' ./') in GENERAL or not normalized.strip(' ./') or
            normalized.startswith(('[gmail]', '[google mail]')) or
            any(c in normalized for c in '*%"\\') or name != name.strip()):
        raise ValueError

    # IMAP4rev1 mailbox names use modified UTF-7, including a literal & as &-.
    def encode(match):
        if match[0] == '&':
            return '&-'
        text = base64.b64encode(match[0].encode('utf-16-be')).decode('ascii')
        return '&' + text.rstrip('=').replace('/', ',') + '-'

    return '"' + re.sub(r'&|[^ -~]+', encode, name) + '"'


def config(env):
    values = [env['YZ_MAIL_' + key] for key in ('HOST', 'USER', 'PASSWORD', 'FOLDER', 'FROM', 'INBOX')]
    if any(not v.strip() or not v.isprintable() for v in values):
        raise ValueError
    host, user, password, folder, senders, path = values
    if (not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9.-]*', host) or
            not re.fullmatch(r'[a-zA-Z0-9_@.+-]+', user) or not password.isascii() or
            not os.path.isabs(path) or '..' in path.split('/') or os.path.normpath(path) == '/'):
        raise ValueError
    allowed = {s.strip() for s in senders.split(',')}
    if not all(ADDRESS.fullmatch(s) for s in allowed):
        raise ValueError
    return host.lower(), user, password, mailbox(folder), {s.lower() for s in allowed}, os.path.normpath(path)


@contextmanager
def spool(path):
    try:
        os.mkdir(path, 0o700)
    except FileExistsError:
        pass
    directory = os.open(path, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(directory)
        if info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield directory
    finally:
        os.close(directory)


def read_private(directory, name, limit):
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError
        return data


def publish(directory, name, data, *, checkpoint=False):
    tmp = '.fetch-' + secrets.token_hex(16) + '.tmp'
    fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=directory)
    created = True
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
            stream.flush()
            os.fsync(fd)
        if checkpoint:
            os.replace(tmp, name, src_dir_fd=directory, dst_dir_fd=directory)
            tmp = None
        else:
            # link + unlink publishes atomically without rename's overwrite race.
            try:
                os.link(tmp, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
            except FileExistsError:
                if read_private(directory, name, MAX_BYTES) != data:
                    raise FileExistsError from None
                created = False
    finally:
        if tmp:
            os.unlink(tmp, dir_fd=directory)
    os.fsync(directory)
    return created


def resume(directory, name, validity):
    try:
        state = json.loads(read_private(directory, name, 1024))
    except FileNotFoundError:
        return 0
    epoch, uid = state['uidValidity'], state['lastUid']
    if not all(type(n) is int and 0 < n <= MAX_UID for n in (epoch, uid)):
        raise ValueError
    return uid if epoch == validity else 0


class ReadOnlyIMAP(imaplib.IMAP4_SSL):
    def read(self, size):
        # imaplib reads literals before returning a FETCH result to the caller.
        if size > MAX_BYTES:
            self.shutdown()
            raise imaplib.IMAP4.abort('literal too large')
        return super().read(size)


def checked(response):
    status, data = response
    if status != 'OK':
        raise imaplib.IMAP4.error('operation failed')
    return data


def uid_number(token):
    if not re.fullmatch(rb'[1-9][0-9]{0,9}', token) or int(token) > MAX_UID:
        raise ValueError
    return int(token)


def uid_query(client, *args):
    result = checked(client.uid(*args))
    # EXAMINE's UIDVALIDITY was consumed before SEARCH. A new one invalidates this batch.
    if 'UIDVALIDITY' in client.untagged_responses or 'UIDNOTSTICKY' in client.untagged_responses:
        raise imaplib.IMAP4.abort('mailbox changed')
    return result


def pending(client, last):
    if last == MAX_UID:
        return []
    result = uid_query(client, 'SEARCH', None, 'UID', f'{last + 1}:*')
    # A reversed IMAP range can include the previous highest UID even when idle.
    ids = {uid_number(token) for line in result for token in line.split()}
    return sorted(uid for uid in ids if uid > last)[:BATCH]


def fetch(client, uid, *, header):
    section = 'HEADER.FIELDS (FROM)' if header else ''
    query = f'(UID RFC822.SIZE BODY.PEEK[{section}])'
    parts = uid_query(client, 'FETCH', str(uid), query)
    # UID and size may follow the literal; unrelated flag updates are separate rows.
    i, = [i for i, row in enumerate(parts) if isinstance(row, tuple)]
    prefix, raw = parts[i]
    fields = prefix + b' ' + parts[i + 1]
    actual, = re.findall(rb'\bUID +([0-9]+)\b', fields, re.I)
    size, = re.findall(rb'\bRFC822\.SIZE +([0-9]+)\b', fields, re.I)
    label = prefix.upper().replace(b'("FROM")', b'(FROM)')
    if (uid_number(actual) != uid or not parts[i + 1].endswith(b')') or
            not label.endswith(f'BODY[{section}] {{{len(raw)}}}'.encode('ascii'))):
        raise ValueError
    return int(size), raw


def sender(raw):
    end = re.search(rb'\r?\n\r?\n', raw)
    msg = BytesHeaderParser(policy=policy.default).parsebytes(raw[:end.end()] if end else raw)
    fields = msg.get_all('From', [])
    if msg.defects or len(fields) != 1:
        return None
    field = fields[0]
    if field.defects or len(field.addresses) != 1 or field.groups[0].display_name is not None:
        return None
    address = field.addresses[0].addr_spec
    return address.lower() if ADDRESS.fullmatch(address) else None


def collect(client, directory, source, allowed):
    code, values = client.response('UIDVALIDITY')
    if code != 'UIDVALIDITY' or len(values) != 1 or 'UIDNOTSTICKY' in client.untagged_responses:
        raise ValueError
    validity = uid_number(values[0])
    cursor = f'.mail-fetch-{source}.json'
    last = resume(directory, cursor, validity)
    counts = {'saved': 0, 'duplicate': 0, 'filtered': 0, 'oversize': 0}
    for uid in pending(client, last):
        size, head = fetch(client, uid, header=True)
        if size > MAX_BYTES:
            counts['oversize'] += 1
        elif (address := sender(head)) not in allowed:
            counts['filtered'] += 1
        else:
            total, raw = fetch(client, uid, header=False)
            if total != size or len(raw) != size or sender(raw) != address:
                raise ValueError
            new = publish(directory, f'{source}-{validity}-{uid}.eml', raw)
            counts['saved' if new else 'duplicate'] += 1
        # A retry after publication but before this commit must verify the same bytes.
        data = json.dumps({'uidValidity': validity, 'lastUid': uid}).encode('ascii')
        publish(directory, cursor, data, checkpoint=True)
    return counts


def main(env):
    try:
        host, user, password, folder, allowed, path = config(env)
    except (KeyError, ValueError):
        print('收件配置无效，请核对六项 YZ_MAIL_* 参数、专用文件夹和发件人地址。', file=sys.stderr)
        return 2
    try:
        source = hashlib.sha256('\0'.join((host, user, folder)).encode('ascii')).hexdigest()[:32]
        with spool(path) as directory:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.load_default_certs()
            with ReadOnlyIMAP(host, 993, ssl_context=context, timeout=30) as client:
                checked(client.login(user, password))
                checked(client.select(folder, readonly=True))
                counts = collect(client, directory, source, allowed)
        print(json.dumps(counts))
        return 0
    except FileExistsError:
        print('同名邮件内容不一致，原件未覆盖，请核查后重试。', file=sys.stderr)
    except PermissionError:
        print('请核对本机收件目录的归属和私有权限。', file=sys.stderr)
    except BlockingIOError:
        print('收件目录忙，请稍后重试。', file=sys.stderr)
    except Exception:
        # IMAP exceptions can include credentials, server responses or mail content.
        print('收件未完成，请检查连接、邮箱和本机存储后从断点重试。', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main(os.environ))
