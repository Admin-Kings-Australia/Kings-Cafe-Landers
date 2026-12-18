// Run explicitly from the service shell. Never create a real booking or schedule reminders.
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {bookingMessage,createMailRoutes} from './mail-worker.mjs';
import {addDays,today} from './venues.mjs';

export async function sendSample(localPart,email,{env=process.env,connect,kind='confirmed'}={}) {
  if(!['confirmed','oneDay','twoHours'].includes(kind) || !['no-reply','bookings'].includes(localPart) || !/^[a-z0-9_.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email||'')) {
    throw Error('Specify the sender prefix and one test recipient.');
  }
  const sender=localPart+'@kingssteaksandseafood.com.au';
  const route=createMailRoutes({STEAKHOUSE_MAIL_FROM:sender,STEAKHOUSE_RESEND_API_KEY:env.STEAKHOUSE_RESEND_API_KEY},connect).steakhouse;
  if(!route || route.sender!==sender) throw Error('Check the steakhouse mail configuration.');
  const message=bookingMessage({
    booking_id:'test-'+randomUUID(),kind,venue:'steakhouse',service:'dinner',
    name:'Sample Guest',email,guests:4,date:addDays(today(),kind==='confirmed'?7:kind==='oneDay'?1:0),time:'18:30',
    notes:'Could we have a booth for our anniversary?'
  },sender);
  message.subject='[TEST] '+message.subject;
  const result=await route.smtp.sendMail(message);
  if(result.accepted?.length!==1 || result.rejected?.length) throw Error('Check the delivery logs.');
  return result.messageId;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    if(![4,5].includes(process.argv.length)) throw Error('Expected a sender prefix and one recipient.');
    const id=await sendSample(process.argv[2],process.argv[3],{kind:process.argv[4]});
    console.log('Provider accepted one test. Check the inbox and authentication results.',id);
  } catch(error) {
    console.error('Sample delivery stopped',error.code||'configuration or delivery error',error.responseCode||'');
    process.exitCode=1;
  }
}
