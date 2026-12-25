import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../demo/mail-fetch.py', import.meta.url));
const limit = 24 * 1024 * 1024;

// Only replace the socket. Exercise imaplib's real EXAMINE, UID and literal handling.
const transport = String.raw`
import fcntl, imaplib, io, json, os, runpy, socket, ssl, sys

fixture = json.load(sys.stdin)
rows = fixture.get('rows', {})
commands = []

def offline(*args, **kwargs):
    raise AssertionError('network disabled')

socket.create_connection = socket.getaddrinfo = offline

class Server(io.BytesIO):
    def makefile(self, mode):
        return self

    def shutdown(self, how):
        pass

    def sendall(self, data):
        tag, command = data.rstrip(b'\r\n').split(b' ', 1)
        text = command.decode('ascii')
        commands.append('LOGIN' if text.startswith('LOGIN ') else text)
        response = b''
        status = b'OK done'
        if text == 'CAPABILITY':
            response = b'* CAPABILITY IMAP4rev1\r\n'
        elif text.startswith('LOGIN '):
            if fixture.get('failLogin'):
                status = b'NO qa-user@example.invalid fake-password PRIVATE-SUBJECT'
        elif text.startswith('EXAMINE '):
            response = b'* %d EXISTS\r\n' % len(rows)
            if fixture.get('epoch', 91) is not None:
                response += b'* OK [UIDVALIDITY %d] valid\r\n' % fixture.get('epoch', 91)
        elif text.startswith('UID SEARCH UID '):
            start = int(text.split()[-1].split(':')[0])
            ids = sorted(map(int, rows), reverse=True)
            found = [n for n in ids if n >= start] or ids[:1]
            response = b'* SEARCH ' + b' '.join(str(n).encode() for n in found) + b'\r\n'
        elif text.startswith('UID FETCH '):
            uid = text.split()[2]
            row = rows[uid]
            header = 'HEADER.FIELDS' in text
            field = row.get('from', 'qa@example.invalid')
            head = ('From: ' + field + '\r\n\r\n').encode() if field else b'\r\n'
            body = ('From: ' + row.get('bodyFrom', field) + '\r\nSubject: PRIVATE-SUBJECT\r\n\r\n').encode()
            body += b'\x00\xff' + row.get('body', 'mock').encode() + b'\r\n'
            size = row.get('size', len(body))
            if row.get('fail') and not header:
                status = b'NO PRIVATE-SUBJECT'
            elif header:
                response = b'* 1 FETCH (UID %d RFC822.SIZE %d BODY[HEADER.FIELDS (FROM)] {%d}\r\n' % (int(uid),size,len(head)) + head + b')\r\n'
                if row.get('quoted'):
                    response = response.replace(b'(FROM)', b'("From")', 1)
            else:
                if row.get('pad'):
                    body = body.ljust(size, b'x')
                response = b'* 1 FETCH (BODY[] {%d}\r\n' % row.get('literal', len(body)) + body
                response += b' UID %d RFC822.SIZE %d)\r\n' % (int(row.get('uid', uid)),size)
                if row.get('epochChange'):
                    response += b'* OK [UIDVALIDITY 92] new mailbox\r\n'
        elif text == 'LOGOUT':
            response = b'* BYE done\r\n'
        else:
            raise AssertionError('unexpected command')
        self.seek(0)
        self.truncate()
        self.write(response + tag + b' ' + status + b'\r\n')
        self.seek(0)

def connect(client, timeout):
    assert client.host == 'mail.example.invalid' and client.port == 993 and 0 < timeout <= 60
    assert client.ssl_context.verify_mode == ssl.CERT_REQUIRED and client.ssl_context.check_hostname
    return Server(b'* OK mock\r\n')

imaplib.IMAP4_SSL._create_socket = connect
if fixture.get('busy'):
    lock = os.open(os.environ['YZ_MAIL_INBOX'], os.O_RDONLY | os.O_DIRECTORY)
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
if fixture.get('failCommit'):
    def unavailable(*args, **kwargs):
        raise OSError('PRIVATE-SUBJECT')
    os.replace = unavailable
try:
    runpy.run_path(sys.argv[1], run_name='__main__')
finally:
    os.write(3, json.dumps(commands).encode())
`;

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'yz-fetch-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const dir = join(root, 'inbox');
  const env = {YZ_MAIL_HOST:'mail.example.invalid', YZ_MAIL_USER:'qa-user@example.invalid',
    YZ_MAIL_PASSWORD:'fake-password', YZ_MAIL_FOLDER:'待归档 & QA',
    YZ_MAIL_FROM:'qa@example.invalid, vendor+lab@example.invalid', YZ_MAIL_INBOX:dir};
  function run(fixture = {}, status = 0, options = {}) {
    const p = spawnSync('python3', ['-I', '-B', '-c', transport, script], {
      env:{PATH:process.env.PATH, ...env, ...options}, input:JSON.stringify(fixture),
      stdio:['pipe', 'pipe', 'pipe', 'pipe'], encoding:'utf8', timeout:10000,
    });
    assert.ifError(p.error);
    assert.doesNotMatch(p.stdout + p.stderr, /example\.invalid|fake-password|PRIVATE-SUBJECT|Traceback|待归档|yz-fetch-/);
    assert.equal(p.status, status, p.stderr);
    if (!status) assert.equal(p.stderr, '');
    else assert.ok(p.stderr.trim());
    return {commands:JSON.parse(p.output[3]), counts:status ? null : JSON.parse(p.stdout)};
  }
  const files = () => readdirSync(dir).map(name => join(dir, name));
  const mail = () => files().filter(name => name.endsWith('.eml'));
  const cursor = () => files().find(name => name.endsWith('.json'));
  return {run, env, dir, root, files, mail, cursor};
}

test('缺任一配置、普通文件夹、模糊地址或不安全目录时不登录', t => {
  const {env, run, root, dir} = sandbox(t);
  for (const name of Object.keys(env)) assert.deepEqual(run({}, 2, {[name]:undefined}).commands, []);
  for (const folder of [' ', 'InBoX', '收件箱', '[Gmail]/All Mail', '*', 'QA\r\nINBOX']) {
    assert.deepEqual(run({}, 2, {YZ_MAIL_FOLDER:folder}).commands, []);
  }
  for (const from of ['*@example.invalid', 'qa@example.invalid,', 'QA <qa@example.invalid>']) {
    assert.deepEqual(run({}, 2, {YZ_MAIL_FROM:from}).commands, []);
  }
  assert.deepEqual(run({}, 2, {YZ_MAIL_INBOX:'relative'}).commands, []);
  symlinkSync(root, dir);
  assert.deepEqual(run({}, 1).commands, []);
  chmodSync(root, 0o755);
  assert.deepEqual(run({}, 1, {YZ_MAIL_INBOX:root}).commands, []);
});

test('只读检查单一 From，仅命中精确地址才取正文，保留原件字节及私有权限', t => {
  const {run, dir, files, mail} = sandbox(t);
  const rows = {
    2:{}, 3:{from:'qa@example.invalid.evil'}, 4:{from:'"qa@example.invalid" <no@example.invalid>'},
    5:{from:'qa@example.invalid, no@example.invalid'}, 6:{from:'qa@example.invalid\r\nFrom: qa@example.invalid'},
    7:{from:''}, 8:{from:'Group:qa@example.invalid;'}, 9:{from:'=?UTF-8?B?5rWL6K+V?= <vendor+lab@EXAMPLE.INVALID>'},
  };
  const {counts, commands} = run({rows});
  assert.deepEqual(counts, {saved:2, duplicate:0, filtered:6, oversize:0});
  assert.deepEqual(commands.slice(0,4), ['CAPABILITY','LOGIN','EXAMINE "&X4VfUmhj- &- QA"','UID SEARCH UID 1:*']);
  assert.equal(commands.at(-1), 'LOGOUT');
  assert.deepEqual(commands.slice(4,-1), Object.keys(rows).flatMap(uid => [
    `UID FETCH ${uid} (UID RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM)])`,
    ...(['2','9'].includes(uid) ? [`UID FETCH ${uid} (UID RFC822.SIZE BODY.PEEK[])`] : []),
  ]));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(mail().length, 2);
  const first = mail().find(name => name.endsWith('-91-2.eml'));
  assert.deepEqual(readFileSync(first), Buffer.from('From: qa@example.invalid\r\nSubject: PRIVATE-SUBJECT\r\n\r\n\x00\xffmock\r\n','latin1'));
  for (const file of files()) {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.doesNotMatch(file, /example\.invalid|SUBJECT|\.tmp$/);
  }
});

test('按 UID 升序每批最多 20 封，空窗不重取，UIDVALIDITY 变化从头收且不覆盖', t => {
  const {run, cursor, mail} = sandbox(t);
  const rows = Object.fromEntries(Array.from({length:22}, (_,i) => [i+1, i < 20 ? {from:'no@example.invalid'} : {}]));
  assert.equal(run({rows}).counts.filtered, 20);
  assert.deepEqual(JSON.parse(readFileSync(cursor())), {uidValidity:91, lastUid:20});
  const second = run({rows}, 0, {YZ_MAIL_PASSWORD:'rotated'});
  assert.ok(second.commands.includes('UID SEARCH UID 21:*'));
  assert.equal(second.counts.saved, 2);
  assert.ok(!run({rows}).commands.some(s => s.startsWith('UID FETCH')));
  assert.equal(run({rows:{21:{body:'new'}}, epoch:92}).counts.saved, 1);
  assert.equal(mail().length, 3);
  assert.equal(run({rows:{21:{}}}, 0, {YZ_MAIL_FOLDER:'Other QA'}).counts.saved, 1);
  assert.equal(mail().length, 4);
});

test('24 MiB 可收，超限只查头，虚报长度、UID 或发件人不推进断点', t => {
  const {run, cursor, mail} = sandbox(t);
  const {counts, commands} = run({rows:{1:{size:limit,pad:true}, 2:{size:limit+1}}});
  assert.equal(counts.oversize, 1);
  assert.equal(statSync(mail()[0]).size, limit);
  assert.ok(!commands.some(s => s.includes('FETCH 2 ') && s.includes('PEEK[]')));
  for (const row of [{size:512}, {uid:99}, {bodyFrom:'no@example.invalid'}, {literal:limit+1}]) {
    run({rows:{3:row}}, 1);
    assert.equal(JSON.parse(readFileSync(cursor())).lastUid, 2);
    assert.equal(mail().length, 1);
  }
});

test('兼容带引号的字段名，收取中 UIDVALIDITY 改变时不得沿用旧 UID', t => {
  const {run, cursor, mail} = sandbox(t);
  run({rows:{4:{quoted:true}, 5:{epochChange:true}}}, 1);
  assert.equal(mail().length, 1);
  assert.deepEqual(JSON.parse(readFileSync(cursor())), {uidValidity:91, lastUid:4});
  assert.equal(run({epoch:92, rows:{1:{}}}).counts.saved, 1);
  assert.deepEqual(JSON.parse(readFileSync(cursor())), {uidValidity:92, lastUid:1});
});

test('收取失败从该封重试，不跨过失败 UID，不输出原始错误或凭据', t => {
  const {run, cursor, mail} = sandbox(t);
  run({failLogin:true}, 1);
  run({epoch:null}, 1);
  assert.equal(cursor(), undefined);
  const first = run({rows:{1:{}, 2:{fail:true}, 3:{}}}, 1);
  assert.ok(!first.commands.some(s => s.includes('FETCH 3 ')));
  assert.equal(JSON.parse(readFileSync(cursor())).lastUid, 1);
  const retry = run({rows:{1:{}, 2:{}, 3:{}}});
  assert.ok(retry.commands.includes('UID SEARCH UID 2:*'));
  assert.equal(retry.counts.saved, 2);
  assert.equal(mail().length, 3);
});

test('落盘后断点写失败可幂等续跑，冲突不覆盖，坏断点与并发锁均停止', t => {
  const {run, files, mail, cursor} = sandbox(t);
  const rows = {77:{}};
  run({rows, failCommit:true}, 1);
  assert.equal(files().length, 1);
  const original = mail()[0], before = statSync(original), bytes = readFileSync(original);
  run({rows:{77:{body:'changed'}}}, 1);
  assert.equal(cursor(), undefined);
  assert.deepEqual(readFileSync(original), bytes);
  assert.equal(run({rows}).counts.duplicate, 1);
  assert.equal(statSync(original).ino, before.ino);
  assert.deepEqual(run({rows,busy:true}, 1).commands, []);
  writeFileSync(cursor(), '{');
  run({rows}, 1);
  assert.equal(readFileSync(cursor(), 'utf8'), '{');
  assert.equal(files().length, 2);
});
