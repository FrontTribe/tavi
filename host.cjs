'use strict';

// The host owns all capabilities. Tavi code receives a copy of data and
// cannot open arbitrary files, make outbound requests or choose a port.
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {prepare, LanguageError, createRuntime}=require('./tavi.cjs');
const {load,locate}=require('./modules.cjs');
const limit=1024*1024;
class InputError extends Error {
  constructor(message,status=400) {super(message);this.status=status;}
}
function parseJSON(bytes) {
  if(bytes.length>limit) throw new InputError('JSON input exceeds 1 MiB.',413);
  let value;
  try {
    value=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes));
  } catch {throw new InputError('Expected one UTF-8 JSON document.');}
  const bad=/[\uD800-\uDFFF]/u;
  function verify(x,depth) {
    if(typeof x==='string' && bad.test(x)) throw new InputError('Expected valid Unicode text.');
    if(typeof x==='number' && !Number.isFinite(x)) throw new InputError('Expected a finite number.');
    if(x===null || typeof x!=='object') return;
    if(depth>=64) throw new InputError('JSON input is nested too deeply.');
    for(const key of Object.keys(x)) {
      if(bad.test(key)) throw new InputError('Expected a valid Unicode key.');
      verify(x[key],depth+1);
    }
  }
  verify(value,0);
  return value;
}
function readJSON(file) {
  const descriptor=file==='-'?0:fs.openSync(file,'r');
  try {
    const bytes=Buffer.alloc(limit+1);
    let at=0;
    while(at<bytes.length) {
      const n=fs.readSync(descriptor,bytes,at,bytes.length-at,null);
      if(!n) break;
      at+=n;
    }
    return parseJSON(bytes.subarray(0,at));
  } finally {if(file!=='-')fs.closeSync(descriptor);}
}
function dataError(error,file) {
  if(error instanceof LanguageError) return {code:'T100',file:error.file||file,line:error.line||1,column:error.column||1,message:error.message};
  return {code:error instanceof InputError?'INPUT':'IO',message:error.message};
}
function application(file,engine='bytecode') {
  const {source,locations}=load(file);
  let run;
  try {run=prepare(source,{engine});} catch(e) {throw locate(e,locations);}
  return input=>{
    try {return run({input}).value;}
    catch(e){throw locate(e,locations);}
  };
}

// A single-process snapshot. Only replace a known Tavi state file when
// its exact content still matches the last read or successful write.
function storage(filename) {
  let state=null,previous;
  function existing() {
    try {
      const stat=fs.lstatSync(filename);
      if(!stat.isFile() || stat.size>limit) throw new Error('Expected a small regular state file.');
      return fs.readFileSync(filename);
    } catch(e) { if(e.code!=='ENOENT')throw e; }
  }
  if(filename) {
    previous=existing();
    if(previous) {
      const obj=parseJSON(previous);
      if(obj?.format!=='tavi-state-1'||!Object.hasOwn(obj,'state'))throw new Error('Refusing to overwrite an unrelated file.');
      state=createRuntime().fromJS({line:1,column:1},obj.state);
    }
  }
  return {
    read:()=>state,
    write(next) {
      if(filename) {
        const bytes=Buffer.from(JSON.stringify({format:'tavi-state-1',state:next})+'\n');
        if(bytes.length>limit)throw new Error('State exceeds 1 MiB.');
        const temp=filename+'.'+randomUUID()+'.tmp';
        fs.writeFileSync(temp,bytes,{flag:'wx',mode:0o600});
        try {
          if(previous) {
            if(!existing()?.equals(previous))throw new Error('The store changed outside this server.');
            fs.renameSync(temp,filename);
          } else fs.linkSync(temp,filename);
          previous=bytes;
        } finally {try {fs.unlinkSync(temp);} catch(e){if(e.code!=='ENOENT')throw e;}}
      }
      state=next;
    }
  };
}
function service(file,{engine='bytecode',store}={}) {
  const apply=application(file,engine);
  const local=storage(store);
  return ({method,path,query={},body=null})=>{
    const response=apply({method,path,query,body,state:local.read()});
    if(!response || !Number.isInteger(response.status) || response.status<200 || response.status>599 ||
      !Object.hasOwn(response,'body'))throw new Error('Expected {status: Number, body: value}.');
    if(Object.hasOwn(response,'state') && response.status<300) {
      if(method!=='POST')throw new Error('Only POST can update state.');
      local.write(response.state);
    }
    return {status:response.status,body:response.body};
  };
}
function createServer(file,options) {
  const processRequest=service(file,options);
  const server=http.createServer({maxHeaderSize:16384},async (req,res)=>{
    const send=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(status===204||status===205||status===304?'':JSON.stringify(body)+'\n');
    };
    try {
      const hosts=['127.0.0.1','localhost'].map(x=>x+':'+req.socket.localPort);
      if(!hosts.includes(req.headers.host)||req.headers.origin!==undefined)throw new InputError('Use a local client.',403);
      if(!['GET','POST'].includes(req.method))throw new InputError('Expected GET or POST.',405);
      const url=new URL(req.url,'http://127.0.0.1');
      let body=null;
      if(req.method==='POST') {
        if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json')throw new InputError('Expected application/json.',415);
        if(Number(req.headers['content-length'])>limit)throw new InputError('Request exceeds 1 MiB.',413);
        const chunks=[];
        let size=0;
        for await(const chunk of req.iterator({destroyOnReturn:false})) {
          size+=chunk.length;
          if(size>limit)throw new InputError('Request exceeds 1 MiB.',413);
          chunks.push(chunk);
        }
        body=parseJSON(Buffer.concat(chunks));
      }
      const result=processRequest({method:req.method,path:url.pathname,query:Object.fromEntries(url.searchParams),body});
      send(result.status,result.body);
    } catch(e) {
      req.resume();
      if(e instanceof InputError) send(e.status,{error:e.message});
      else if(e instanceof LanguageError)send(422,{error:e.message,line:e.line,column:e.column});
      else {console.error('tavi serve: '+e.message);send(500,{error:'Application failed.'});}
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  return server;
}
function serve(args) {
  const usage='serve FILE [--engine bytecode|tree] [--port 3000] [--store FILE]';
  const [file,...rest]=args;
  if(!file||file.startsWith('-'))throw new Error(usage);
  const options={port:3000};
  for(let i=0;i<rest.length;i+=2) {
    const key=rest[i],v=rest[i+1];
    if(key==='--engine'&&['bytecode','tree'].includes(v))options.engine=v;
    else if(key==='--port'&&/^\d{1,5}$/.test(v)&&Number(v)<=65535)options.port=Number(v);
    else if(key==='--store'&&v&&!v.startsWith('-'))options.store=path.resolve(v);
    else throw new Error(usage);
  }
  const server=createServer(file,options);
  server.on('error',e=>{console.error('tavi serve: '+e.message);process.exitCode=1;});
  server.listen(options.port,'127.0.0.1',()=>console.log('Listening on http://127.0.0.1:'+server.address().port));
}
module.exports={parseJSON,readJSON,dataError,application,service,createServer,serve,InputError};
