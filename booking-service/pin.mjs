import {readFileSync,writeFileSync} from 'node:fs';
import {randomInt} from 'node:crypto';
import {join} from 'node:path';

export function staffPin(directory, environment = process.env) {
  if(environment.STAFF_PIN !== undefined) return environment.STAFF_PIN;
  const file=join(directory,'staff-pin');
  try {
    writeFileSync(file,String(randomInt(10000)).padStart(4,'0')+'\n',{mode:0o600,flag:'wx'});
  } catch(error) {
    if(error.code!=='EEXIST') throw error;
  }
  return readFileSync(file,'utf8').trim();
}
