'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseJSON,service,InputError}=require('./host.cjs');
const {runAgent,decide,tools}=require('./projects/agent/runner.cjs');
const file=path.join(__dirname,'projects/service/scores.tavi');
function scratch(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tavi-data-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,'state.json');
}
function cli(args,input='') {
  return spawnSync(process.execPath,['cli.cjs',...args],{cwd:__dirname,encoding:'utf8',input,timeout:30000});
}
test('data files, standard input, structured errors and exclusive output',t=>{
  for(const engine of ['tree','bytecode']) {
    const path=scratch(t),args=['--engine',engine,'--json','--input','-','-e','show "ignore"\ninput.points * 2'];
    const p=cli(args,'{"points":21}');
    assert.equal(p.status,0,p.stderr);assert.equal(p.stdout,'42\n');
    const bad=cli(args,'{}');
    assert.equal(bad.status,1);assert.equal(bad.stdout,'');
    assert.equal(JSON.parse(bad.stderr).line,2);
    assert.equal(JSON.parse(cli(args,'not JSON').stderr).code,'INPUT');
    const out=['--input','projects/service/scores.json','--output',path,'--json','projects/service/summary.tavi'];
    assert.equal(cli(out).status,0);
    assert.equal(cli(out).status,1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path)),{count:2,total:40});
  }
  assert.equal(cli(['--input','-','-']).status,2);
});
test('input rejects malformed encoding and unsafe lengths before evaluating the program',()=>{
  for(const value of [Buffer.from([255]),Buffer.from([239,187,191,49]),'1e999','"\\ud801"', '{"\\udc00":0}',
    '['.repeat(65)+'0'+']'.repeat(65),' '.repeat(1048576)+'0']) {
    assert.throws(()=>parseJSON(Buffer.from(value)),InputError);
  }
  assert.deepEqual(parseJSON(Buffer.from('{"name":0,"name":2}')),{name:2});
});
test('a score persists across sessions without accepting invalid writes',t=>{
  const store=scratch(t), app=service(file,{store});
  const get={method:'GET',path:'/scores'};
  const post={method:'POST',path:'/scores',body:{player:'Kai',points:12}};
  assert.equal(app(get).body.total,0);
  assert.equal(app(post).status,201);
  assert.equal(app({...post,body:{player:'',points:99}}).status,400);
  assert.throws(()=>app({...post,body:{player:'x',points:'13'}}),/Score/);
  assert.equal(service(file,{store,engine:'tree'})(get).body.total,12);
  fs.writeFileSync(store,'{}');
  assert.throws(()=>app(post),/changed/);
  assert.throws(()=>service(file,{store}),/unrelated/);
  assert.equal(fs.readFileSync(store,'utf8'),'{}');
});
test('agent tools are explicitly registered and action loops stop',async()=>{
  for(const [sku,result] of [['lamp','ship'],['desk','wait']])assert.equal((await runAgent(decide,{sku},tools)).action,result);
  await assert.rejects(runAgent(()=>({tool:'unknown'}),{},tools),/permitted/);
  await assert.rejects(runAgent(()=>({tool:'lookup',args:{sku:'a'}}),{},tools,2),/limit/);
  await assert.rejects(runAgent(decide,{sku:7},tools),/product ID/);
});
