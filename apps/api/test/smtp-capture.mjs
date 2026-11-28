import { createServer } from 'node:net';

/**
 * A minimal in-process SMTP server for tests: it accepts plain SMTP on 127.0.0.1, records each message and can be told
 * to answer the next DATA commands with a temporary (451) or permanent (550) failure. No network or credentials needed.
 */
export async function startSmtpCapture() {
  const messages = [];
  const failures = [];
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let envelope = { from: null, to: [] };
    socket.write('220 capture.test ESMTP\r\n');
    socket.on('data', chunk => {
      buffer += chunk;
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const raw = buffer.slice(0, end).replace(/^\.\./gm, '.');
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push({ ...envelope, raw, text: decodeQuotedPrintable(raw) });
          envelope = { from: null, to: [] };
          socket.write('250 2.0.0 queued\r\n');
          continue;
        }
        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd === -1) return;
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const command = line.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') socket.write('250-capture.test\r\n250 8BITMIME\r\n');
        else if (command === 'MAIL') { envelope.from = line.slice(10); socket.write('250 2.1.0 ok\r\n'); }
        else if (command === 'RCPT') { envelope.to.push(line.slice(8)); socket.write('250 2.1.5 ok\r\n'); }
        else if (command === 'DATA') {
          const failure = failures.shift();
          if (failure) socket.write(`${failure} capture refused this message\r\n`);
          else { inData = true; socket.write('354 end with <CRLF>.<CRLF>\r\n'); }
        } else if (command === 'RSET' || command === 'NOOP') { envelope = { from: null, to: [] }; socket.write('250 2.0.0 ok\r\n'); }
        else if (command === 'QUIT') { socket.write('221 2.0.0 bye\r\n'); socket.end(); return; }
        else socket.write('502 5.5.2 not implemented\r\n');
      }
    });
    socket.on('error', () => {});
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    messages,
    /** Queue SMTP reply codes for the next DATA commands, for example ['451', '451'] or ['550']. */
    failNext(codes) { failures.push(...codes); },
    clear() { messages.length = 0; failures.length = 0; },
    close() { return new Promise(resolve => server.close(resolve)); },
  };
}

function decodeQuotedPrintable(raw) {
  return raw.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_match, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/** The token from the first link in a captured message for the given path ('verify-email' or 'reset-password'). */
export function tokenFrom(message, path) {
  const match = message.text.match(new RegExp(`/${path}\\?token=([A-Za-z0-9_-]{43})`));
  if (!match) throw new Error(`No ${path} link in the captured message`);
  return match[1];
}
