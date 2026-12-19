'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {spawnSync} = require('node:child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const {load} = require('./modules.cjs');
function project(t,files) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tavi project '));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  for(const [k,v] of Object.entries(files)) fs.writeFileSync(path.join(dir,k),v);
  return path.join(dir,'main.tavi');
}
function cli(args) {return spawnSync(process.execPath,[path.join(__dirname,'cli.cjs'),...args],{encoding:'utf8'});}
test('imports are relative to each file and evaluate shared modules once', t=>{
  const file=project(t,{
    'main.tavi':'import "./left.tavi"\nimport "./right.tavi"\nshow twice(value) + more',
    'left.tavi':'import "./base.tavi"\nfn twice(x) = x*2',
    'right.tavi':"import './base.tavi' # shared\nlet more = value+1",
    'base.tavi':'let value = 5'
  });
  assert.equal(load(file).locations[0].line,1);
  for(const engine of ['tree','bytecode']) assert.equal(cli(['--engine',engine,file]).stdout,'16\n');
  assert.match(cli(['--disassemble',file]).stdout,/CALL/);
  const target=file+'.rs';
  assert.equal(cli(['build',file,'--emit-rust','-o',target]).status,0);
  assert.match(fs.readFileSync(target,'utf8'),/tavi_fn_/);
});
test('loader rejects cycles, generated output, unsafe paths and late imports',t=>{
  for(const [root,other,pattern] of [
    ['import "./b.tavi"','import "./main.tavi"',/cycle/],
    ['import "./b.tavi"','show 42',/only declare/],
    ['show 1\nimport "./b.tavi"','',/before/],
    ['import "/b.tavi"','',/relative/]
  ])assert.throws(()=>load(project(t,{'main.tavi':root,'b.tavi':other})),pattern);
});
test('CLI reports the library source for runtime and parse errors',t=>{
  for(const lib of ['fn bad() = 1 / 0','fn bad() = (1 + )']) {
    const file=project(t,{'main.tavi':'import "./lib.tavi"\nshow bad()','lib.tavi':'# math\n'+lib});
    for(const engine of ['tree','bytecode']){
      const r=cli(['--engine',engine,file]);
      assert.equal(r.status,1);
      assert.match(r.stderr,/lib\.tavi:2:/);
    }
  }
});
