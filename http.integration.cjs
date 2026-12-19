'use strict';
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {createServer}=require('./host.cjs');
const test=require('node:test');

test('local HTTP server validates requests and preserves successful writes',async t=>{
  const server=createServer(__dirname+'/projects/service/scores.tavi');
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const port=server.address().port;
  const request=(method='GET',text='',headers={},path='/scores')=>new Promise((resolve,reject)=>{
    const req=http.request({hostname:'127.0.0.1',port,method,path,headers:{'Content-Type':'application/json',Connection:'close',...headers}},res=>{
      let value='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{value+=chunk;});
      res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(value)}));
    });
    req.on('error',reject);req.end(text);
  });
  assert.equal((await request()).body.total,0);
  assert.equal((await request('GET','',{},'/other')).status,404);
  assert.equal((await request('DELETE')).status,405);
  assert.equal((await request('GET','',{Origin:'https://example.com'})).status,403);
  assert.equal((await request('GET','',{Host:'other.invalid'})).status,403);
  assert.equal((await request('POST','{}',{'Content-Type':'text/plain'})).status,415);
  assert.equal((await request('POST','not json')).status,400);
  assert.equal((await request('POST','{}')).status,422);
  assert.equal((await request('POST','{}',{'Content-Length':1048577})).status,413);
  const responses=await Promise.all([10,20,30].map(points=>request('POST',JSON.stringify({player:'Kai',points}))));
  assert(responses.every(r=>r.status===201));
  assert.equal((await request()).body.total,60);
});
