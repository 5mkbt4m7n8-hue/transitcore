import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';
import {monitor} from './compare.mjs';
const test=monitor();
let last=0, snapshots=0, peak=0;
for(const file of process.argv.slice(2).sort()){
  for await (const line of createInterface({input:createReadStream(file)})){
    if(!line.trim()) continue;
    const packet=JSON.parse(line);
    if(packet.at<last)throw Error('Packets out of order');
    test.ingest(packet);
    last=packet.at;
    if(packet.kind==='gps'&&!packet.error){
      const rows=test.view(last).rows;
      snapshots+=rows.length;
      peak=Math.max(peak,rows.length);
    }
  }
}
if(!last) throw Error('Missing recordings');
const {rows,recent,...summary}=test.view(last);
console.log(JSON.stringify({snapshots,peak,...summary},null,2));
