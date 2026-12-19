'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { buildNative, emitRust } = require('./native.cjs');

const rustc = spawnSync('rustc', ['--version']);
const native = rustc.error?.code === 'ENOENT' && !process.env.TAVI_REQUIRE_RUST ? test.skip : test;
const streams = { jsonInput:true, jsonOutput:true };
const locations = [
  {file:'/build/project/lib/score.tavi',line:9},
  {file:'/build/project/lib/score.tavi',line:10},
  {file:'/build/project/main.tavi',line:2},
  {file:'/build/project/main.tavi',line:3}
];
const script = [
  'record Player(hp: Number)',
  'fn points(team: [Player]) = team |> map(it.hp) |> sum',
  'show "this output stays private"',
  '{total: points(input.team), count: len(input.team)}'
].join('\n');

function program(t, source, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tavi-host-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const binary = path.join(dir,'host.exe');
  buildNative(source, binary, options);
  return input => {
    const proc = spawnSync(binary, [], {input, encoding:'utf8',timeout:15000,maxBuffer:2**21});
    if (proc.error) throw proc.error;
    assert.equal(proc.signal, null);
    return proc;
  };
}

test('standalone streams are opt-in and source maps only expose basenames', () => {
  const plain = emitRust('show 1');
  assert.doesNotMatch(plain,/read_json_input|std::io::stdin/);
  const aggregate = emitRust('show 1..12 |> map(it) |> join(",")', { jsonInput:true });
  assert.doesNotMatch(aggregate,/Bounded integer and row pipeline/,
    'An early return must never skip stdin validation.');
  const mapped = emitRust(script,{...streams, label:'/build/project/main.tavi', locations});
  assert.doesNotMatch(mapped,/\/build\/project/);
  assert.match(mapped,/1\.\.=2 => \("score\.tavi"/);
  assert.match(mapped,/3\.\.=4 => \("main\.tavi"/);
  assert.throws(() => emitRust('',{locations:[{file:'unknown',line:-1}]}), /Invalid source location/);
  for (const option of [{jsonInput:true},{jsonOutput:true}]) {
    assert.throws(() => emitRust('',{...option,library:true}), /standalone/);
  }
});

native('JSON input round trips arbitrary data, escapes and duplicate keys', t => {
  const run = program(t,'show "hidden"\ninput',streams);
  const samples = [
    'null', 'true','false','-0', '-1.250e+2', '4.94e-324',
    '"\\t\\n\\r\\b\\f\\u0000\\/\\\\\\""', '"\\uD83C\\uDF15"',
    ' {"\\u0061":[1],"a":[2], "🌕":"水", "__proto__":null, "constructor":false} \n',
    '[]','{}','[null,{"abc":[1,2]},false]',
    '['.repeat(64)+'0'+']'.repeat(64),
    '"'+ 'x'.repeat(65536)+'"',
    ' '.repeat(1048575)+'1',
    JSON.stringify(Array.from({length:200}, (_,i) => ({
      actor:i, active:i%2===0, coords:[i/7,1-i], tags:['row '+i,'café'], extra:null
    })))
  ];
  for (const input of samples) {
    const proc = run(input);
    assert.equal(proc.status, 0, proc.stderr);
    assert.equal(proc.stderr, '');
    assert.equal(proc.stdout.trimEnd().split('\n').length,1);
    assert.deepEqual(JSON.parse(proc.stdout),JSON.parse(JSON.stringify(JSON.parse(input))));
  }
  for (const input of ['', 'NaN','+2','01','-.5','1.', '1e-', '1e500','"\\uD800"', '"\\uDE00"',
    '"\\uD800\\u0000"', '"\\q"', '"a\nb"', '[1,]', '[1 2]', '{"a":1,}', '{a:true}', '{} null', 'T',
    Buffer.from([0xff,0xff]), '['.repeat(65)+'0'+']'.repeat(65),
    '"'+ 'x'.repeat(65537)+'"', JSON.stringify(Array(10001).fill(1)), ' '.repeat(1048576)+'1']) {
    const proc = run(input);
    assert.equal(proc.status,1,String(input).slice(0,100));
    assert.equal(proc.stdout,'');
    const error = JSON.parse(proc.stderr);
    assert.equal(error.code,'INPUT');
    assert(error.message);
  }
});

native('JSON host reads external globals in functions and reports original module lines', t => {
  const run = program(t,script,{...streams,locations});
  const result = run('{"team":[{"hp":8},{"hp":4}]}');
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{total:12,count:2});
  assert.deepEqual(JSON.parse(run('{"team":[{"hp":"8"}]}').stderr), {
    code:'T100',file:'score.tavi',line:10,column:11,message:'Expected [Player] for "team".'
  });
  assert.deepEqual(JSON.parse(run('{}').stderr), {
    code:'T100',file:'main.tavi',line:3,column:21,message:'Missing field "team".'
  });
  assert.equal(JSON.parse(run('invalid').stderr).code,'INPUT');
});

native('input and output options also work independently', t => {
  const read = program(t, 'fn get() = input.x\nshow get()\n7', {jsonInput:true});
  assert.equal(read('{"x":4}').stdout,'4\n');
  assert.match(read('invalid').stderr,/^<stdin>:1:1: /);
  assert.match(read('{}').stderr,/^<tavi>:1:\d+: Missing field "x"/);
  const write = program(t,'show "ignored"\nfn f(a) = a',{jsonOutput:true});
  assert.equal(write('').stdout,'null\n');
  const shadow = program(t,'let input = "local"\ninput',streams);
  assert.equal(shadow('{"x":1}').stdout,'"local"\n');
});
