import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

// Local mailbox only. No network transport, SMTP credentials, links in logs or public mailbox routes.
export function rehearsalInbox(directory) {
  if (!directory || !directory.startsWith('/') || resolve(directory).startsWith(resolve('.') + '/'))
    throw Error('Use a private absolute directory outside the application for rehearsal mail');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (statSync(directory).mode & 0o077) throw Error('Rehearsal mailbox must be private');
  const smtp = {
    async sendMail(mail) {
      if (!mail.to.address.endsWith('.invalid'))
        throw Object.assign(Error('Fictional address required'), { responseCode: 550 });
      const { subject, text, from, to } = mail;
      writeFileSync(
        join(directory, Date.now() + '-' + randomUUID() + '.json'),
        JSON.stringify({ from, to, subject, text }, null, 2),
        { mode: 0o600, flag: 'wx' }
      );
      return { accepted: [to.address] };
    },
  };
  return {
    cafe: { sender: 'info@kingsaustralia.com', smtp },
    steakhouse: { sender: 'bookings@kingssteaksandseafood.com.au', smtp },
  };
}
