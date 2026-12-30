import { fixture, liveBreakfast } from './rehearsal.mjs';
import { rehearsalInbox } from '../rehearsal-inbox.mjs';
import { join } from 'node:path';
import { prefix } from '../voice-contract.mjs';

process.umask(0o077);
let stop;
const f = await fixture({ after: (fn) => (stop = fn) }, { manual: true, cafe: liveBreakfast });
const routes = rehearsalInbox(join(f.folder, 'mail'));
f.transport = (mail) => routes.cafe.smtp.sendMail(mail);
const timer = setInterval(() => {
  f.now += 1000;
  void f.flush();
}, 1000);
console.log(
  'Loopback HTTPS rehearsal only. Fictional clock starts 2 January 2027 at 06:00 Brisbane. Use .invalid addresses.'
);
console.log('BASE=' + f.origin + prefix + '\nDIR="' + f.folder + '"');
console.log('Private local headers, CA and mail are in that directory. Ctrl+C removes the rehearsal.');
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  await stop();
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, shutdown);
setTimeout(shutdown, 60 * 60 * 1000).unref();
