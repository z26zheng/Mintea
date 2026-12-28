// Bounded, loopback-only SMTP capture for disposable Supabase Auth tests.
// Decode actual MIME instead of searching quoted-printable source for links.
// The Python standard library receives bytes on stdin, never in command args.
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';

const parse = String.raw`
import email, email.policy, html.parser, json, sys

class Links(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.media = False

    def handle_starttag(self, tag, attrs):
        if tag == 'a':
            self.links.append(dict(attrs).get('href'))
        if tag in ('img', 'iframe', 'script', 'form', 'link', 'object', 'video', 'audio', 'source'):
            self.media = True

message = email.message_from_bytes(sys.stdin.buffer.read(), policy=email.policy.default)
markup = message.get_body(('html',)).get_content()
parser = Links()
parser.feed(markup)
def addresses(header):
    return [a.addr_spec for item in message.get_all(header, []) for a in item.addresses]

print(json.dumps({
    'to': addresses('to') + addresses('cc') + addresses('bcc'),
    'from': addresses('from'),
    'subject': str(message['subject']),
    'links': parser.links,
    'presentation': 'table-layout:fixed' in markup and '<h1' in markup and '{{' not in markup,
    'private': not parser.media and not message.get('List-Unsubscribe') and len(message.get_all('subject')) == 1,
}))
`;

function requireMail(ok) {
  // The decoded values may contain tokens. Never include them in an error.
  if (!ok) throw new Error('Unexpected Auth email content or recipient.');
}

const types = { confirmation: 'signup', recovery: 'recovery', invite: 'invite', email_change: 'email_change' };
export function checkMail(message, envelope, { templates, origin, help }) {
  const { to, from, subject, links, presentation, private: safe } = message;
  requireMail(to.length === 1 && to[0] === envelope && /^[a-z0-9-]+@example\.test$/.test(envelope));
  requireMail(from.length === 1 && from[0] === 'auth@example.test' && presentation && safe && links.length === 1);
  const prefix = 'mailer_subjects_';
  const key = Object.keys(templates).find(k => k.startsWith(prefix) && templates[k] === subject);
  requireMail(key);
  const kind = key.slice(prefix.length);
  const link = links[0];
  if (kind.endsWith('_notification')) {
    requireMail(link === help);
    return { kind, to: envelope };
  }
  let url;
  try { url = new URL(link); } catch { requireMail(false); }
  requireMail(Object.hasOwn(types, kind) && url.origin === origin && !url.username && !url.password &&
    ['/auth/v1/verify', '/verify'].includes(url.pathname) && !url.hash &&
    url.searchParams.getAll('type').length === 1 && url.searchParams.get('type') === types[kind] &&
    url.searchParams.getAll('token').length === 1 && url.searchParams.get('token'));
  const targets = url.searchParams.getAll('redirect_to');
  requireMail(targets.length <= 1);
  if (targets.length) {
    let target;
    try { target = new URL(targets[0]); } catch { requireMail(false); }
    requireMail(!target.username && !target.password && !target.hash &&
      (target.origin === origin || (target.protocol === 'mintea:' && !target.port &&
        ((target.host === 'auth' && target.pathname === '/callback') ||
          (target.host === 'reset-password' && !target.pathname)))));
  }
  return { kind, to: envelope, link };
}

export function captureMail(options) {
  const queue = [], history = [], sockets = new Set();
  const max = 128 * 1024;
  let fault = false;
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(12_000, () => socket.destroy());
    socket.setEncoding('utf8');
    const send = line => socket.write(line + '\r\n');
    let buffer = '', content = null, recipient;
    send('220 local.test ESMTP');
    socket.on('data', bytes => {
      buffer += bytes;
      if (Buffer.byteLength(buffer) > max) { fault = true; return socket.destroy(); }
      while (buffer.includes('\r\n')) {
        const end = buffer.indexOf('\r\n');
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (content !== null) {
          if (line !== '.') {
            content += (line.startsWith('..') ? line.slice(1) : line) + '\r\n';
            if (Buffer.byteLength(content) > max) { fault = true; return socket.destroy(); }
            continue;
          }
          try {
            requireMail(history.length < 32);
            const decoded = spawnSync('python3', ['-I', '-c', parse], {
              env: { PATH: process.env.PATH }, input: content, encoding: 'utf8', timeout: 5000, maxBuffer: max,
            });
            requireMail(decoded.status === 0);
            const delivery = checkMail(JSON.parse(decoded.stdout), recipient, options);
            history.push(delivery);
            if (delivery.link) queue.push({ to: delivery.to, link: delivery.link });
            send('250 OK');
          } catch {
            fault = true;
            send('554 Could not verify local mail');
          }
          content = null;
          recipient = undefined;
        } else if (/^EHLO /i.test(line)) send('250-local.test\r\n250 8BITMIME');
        else if (/^RCPT TO:/i.test(line)) {
          const address = /^RCPT TO:\s*<([a-z0-9-]+@example\.test)>$/i.exec(line)?.[1];
          if (recipient || !address) { fault = true; send('550 Invalid recipient'); }
          else { recipient = address; send('250 OK'); }
        } else if (line === 'DATA' && recipient) { content = ''; send('354 Continue'); }
        else if (line === 'QUIT') return socket.end('221 Bye\r\n');
        else if (line === 'RSET') { recipient = undefined; send('250 OK'); }
        else if (/^(HELO |MAIL FROM:|NOOP)/i.test(line)) send('250 OK');
        else { fault = true; send('500 Unsupported command'); }
      }
    });
  });
  server.maxConnections = 8;
  return {
    server, history, queue,
    validate() { requireMail(!fault && queue.length === 0); },
    close() {
      for (const socket of sockets) socket.destroy();
      server.close();
      queue.length = history.length = 0;
    },
  };
}
