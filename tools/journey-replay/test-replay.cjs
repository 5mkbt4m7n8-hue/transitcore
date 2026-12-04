const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(process.argv[2], 'utf8').split('<script>')[1].split('</script>')[0];
const elements = new Map();
const document = {
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, {
      value: {ttl:'180', filter:'Alle', speed:'60', seek:0}[id],
      replaceChildren(...options) { this.value=options[0]?.value; }
    });
    return elements.get(id);
  }
};
const context = vm.createContext({document, Option: function (_, value) { this.value=value; }, console, setTimeout, clearTimeout});
vm.runInContext(source, context);
const result = vm.runInContext(`
  const sample=data.journeys.find(j=>j.frames[180]?.some(d=>differs(d)&&map(d.C,j.line).length===1));
  journey=sample;
  frames=sample.frames[180];
  const first=frames.findIndex(d=>differs(d)&&map(d.C,journey.line).length===1);
  $('seek').value=first;
  render();
  const drawn=$('motors').innerHTML.includes('aria-label="LED '+map(frames[first].C,journey.line)[0].led+'"');
  const sameTime=$('clock').textContent.includes(time(frames[first].sourceAt))&&
    $('gps').textContent.includes(frames[first].file);
  $('seek').value=first-1;
  $('next').onclick();
  [drawn, sameTime, +$('seek').value===first,
    data.summary.reduce((s,r)=>s+(r[2]===180?(r[3].Aonly??0):0),0),
    data.summary.reduce((s,r)=>s+(r[2]===240?(r[3].Aonly??0):0),0)]
`, context);
assert.deepEqual(Array.from(result.slice(0,3)),[true,true,true]);
const totals = vm.runInContext(`[180,240].map(ttl=>data.summary.filter(r=>r[2]===ttl)
  .reduce(([net,loss],r)=>[net+r[3].C-r[3].A,loss+(r[3].Aonly??0)],[0,0]))`, context);
const isDecemberFixture = vm.runInContext(`data.sources.length===18 &&
  data.journeys.length===319 && data.sources.every(s=>['2026-12-01','2026-12-02'].includes(s[0]))`,context);
if(isDecemberFixture)assert.deepEqual(JSON.parse(JSON.stringify(totals)),[[323,39],[284,29]]);
console.log('PASS: actual replay decision, GPS timestamp, LED index and next difference agree', result.slice(3));
