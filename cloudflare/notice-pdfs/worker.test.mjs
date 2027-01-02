import test from "node:test";
import assert from "node:assert/strict";
import {createHash, randomBytes} from "node:crypto";
import {signNoticePdf} from "../../web/lib/noticePdf.ts";
import worker from "./worker.mjs";

const payload = "%PDF-test";
const id = text => createHash("sha256").update(text).digest("hex");
const key = randomBytes(32).toString("hex");
const {signedUrl,token} = signNoticePdf(id(payload),payload.length,key);
const put = (url,token,body=payload) => new Request(url,{
  method:"PUT",body,headers:{"Content-Type":"application/pdf","Content-Length":String(body.length),Authorization:"Bearer "+token},
});

test("허가받은 파일만 저장하고 원문을 반환한다",async()=>{
  const files = new Map();
  const env = {UPLOAD_KEY:key,PDFS:{
    put:(name,bytes)=>files.set(name,bytes),
    get:name=>files.has(name)?new Response(files.get(name)).body:null,
  }};
  for (const [request,status] of [
    [put(signedUrl,"invalid"),403],
    [put(signedUrl.replace(id(payload),id("other")),token),403],
    [put(signedUrl,token,payload+"!"),413],
    [put(signedUrl,token,"%PDF-nope"),422],
    [new Request(signedUrl),404],
    [new Request(signedUrl,{method:"OPTIONS"}),204],
    [put(signedUrl,token),204],
    [new Request(signedUrl,{method:"HEAD"}),200],
  ]) assert.equal((await worker.fetch(request,env)).status,status);
  assert.equal(files.size,1);
  const response=await worker.fetch(new Request(signedUrl),env);
  assert.equal(response.headers.get("access-control-allow-origin"),"*");
  assert.equal(await response.text(),payload);
});
test("시간이 지난 권한과 용량 초과 파일을 거부한다",async t=>{
  t.mock.method(Date,"now",()=>0);
  const expired=signNoticePdf(id(payload),payload.length,key);
  t.mock.restoreAll();
  assert.equal((await worker.fetch(put(signedUrl,expired.token),{UPLOAD_KEY:key})).status,403);
  assert.throws(()=>signNoticePdf(id(payload),15*1024*1024+1,key));
});
