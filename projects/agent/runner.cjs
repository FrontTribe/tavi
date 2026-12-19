'use strict';

const {application} = require('../../host.cjs');
const path = require('node:path');

// A policy can call a host-provided tool or finish. The host decides which
// tools exist and validates arguments at the boundary, even for trusted rules.
async function runAgent(decide, task, tools, maxSteps=8) {
  if (!(tools instanceof Map) || !Number.isInteger(maxSteps) || maxSteps<1 || maxSteps>64) {
    throw new TypeError('Expected a tool map and a limit of 1 to 64 steps.');
  }
  let last=null;
  for(let step=0;step<maxSteps;step++) {
    const action=await decide({step,task,last});
    if(action?.done===true && Object.hasOwn(action,'result')) return action.result;
    const tool=tools.get(action?.tool);
    if(typeof tool!=='function') throw new Error('Tool is not permitted.');
    last=await tool(action.args);
  }
  throw new Error('Agent step limit reached.');
}

const decide=application(path.join(__dirname,'decide.tavi'));
const tools=new Map([['lookup',async args=>{
  if(typeof args?.sku!=='string') throw new Error('Expected a product ID.');
  return {available:args.sku==='lamp'};
}]]);
if(require.main===module) runAgent(decide,{sku:'lamp'},tools)
  .then(answer=>console.log(JSON.stringify(answer)))
  .catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={runAgent,decide,tools};
