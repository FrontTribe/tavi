'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {prepare, compile, run, LanguageError} = require('./tavi.cjs');
const source = fs.readFileSync(__dirname + '/game/flight.tavi', 'utf8');
for (const engine of ['tree','bytecode']) {
  test(engine + ' imports fresh bounded data without source interpolation', () => {
    const read = prepare('fn read() = input\nread()', {engine});
    const data = [['show 3', 7], true];
    const result = read({input:data});
    data[0].pop();
    assert.deepEqual(result.value,[['show 3', 7], true]);
    assert.deepEqual(result.output,[]);
    assert.equal(read({input:false}).value,false);
    assert.throws(() => read(), /Unknown name/);
    const cycle = []; cycle.push(cycle);
    for(const input of [cycle, Infinity, NaN, undefined, Array(10001).fill(1), 'a'.repeat(65537)]) {
      assert.throws(() => read({input}), LanguageError);
    }
    assert.equal(run('let input = 4\ninput',{engine,input:9}).value,4);
  });
  test(engine + ' simulates collisions, shields and steering in Dusk Runner', () => {
    const step = prepare(source,{engine});
    const flight = (objects,grace=0,x=480) => step({input:[[x,0,3,0,grace,objects,1],1,-1]}).value;
    assert.deepEqual(flight([[488,417,true,1],[488,417,false,1]]).slice(0,6),[488,1,2,25,75,[]]);
    assert.equal(flight([[488,417,false,1]],5)[2],3);
    assert.equal(flight([],0,930)[0],930);
    assert.equal(flight([],0,30)[0],38);
  });
}
test('bytecode reproduces a complete deterministic flight against the tree engine', () => {
  const tree = prepare(source), vm = compile(source);
  let state=[480,0,3,0,0,[],56781];
  while(state[2] && state[1]<5000) {
    const input=[state,0,-1];
    state=vm({input}).value;
    assert.deepEqual(state,tree({input}).value);
  }
  assert.equal(state[2],0);
  assert(state[3]>0);
});

for (const engine of ['tree', 'bytecode']) {
  test(engine + ' validates structured host inputs before using them', () => {
    const score = prepare('record Player(hp: Number)\nlet roster: [Player] = input.players\nshow roster |> map(it.hp) |> sum', {engine});
    const input = {players:[{hp:10},{hp:4}]};
    assert.deepEqual(score({input}).output, ['14']);
    input.players.push({hp:'9'});
    assert.throws(() => score({input}), /Expected \[Player\] for "roster"/);
    assert.deepEqual(run('show input',{engine,input:null}).output,['null']);
  });
}
