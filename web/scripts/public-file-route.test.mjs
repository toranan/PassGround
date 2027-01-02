import { registerHooks, createRequire } from "node:module";
import manifest from "../data/public-post-pdfs.json" with {type:"json"};
import { test } from "node:test";
import assert from "node:assert/strict";

// Resolve the Next.js aliases for Node's native TypeScript runner.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/lib/")) return next(new URL("../"+specifier.slice(2)+".ts",import.meta.url).href,context);
    if (specifier === "@/data/public-post-pdfs.json") return next("data:text/javascript,export default "+encodeURIComponent(JSON.stringify(manifest)),context);
    return next(specifier,context);
  },
});
const { GET, HEAD } = createRequire(import.meta.url)("../app/files/[bucket]/[...path]/route.ts");
hooks.deregister();
const pdf = "posts/1796970182535-nths1d55.pdf";
const origin = "https://static.example.org";
function request(bucket,path,handler=GET) {
  return handler(new Request("https://example.org/files/"+bucket+"/"+path),{
    params:Promise.resolve({bucket,path:path.split("/")}),
  });
}
test("기출과 이전된 공지 PDF는 원본 Storage에 요청하지 않는다", async t => {
  t.mock.method(globalThis,"fetch",()=>assert.fail("Unexpected network request"));
  delete process.env.PUBLIC_POST_PDFS;
  for (const [bucket,path] of [["past-exams","2025/1.pdf"],["attachments",pdf]]) {
    for (const setting of ["","https://abc.supabase.co"]) {
      process.env.PUBLIC_FILES_ORIGIN=setting;
      assert.equal((await request(bucket,path)).status,503);
    }
    process.env.PUBLIC_FILES_ORIGIN=origin;
    for (const method of [GET,HEAD]) {
      const r=await request(bucket,path,method);
      assert.equal(r.status,307);
      assert.equal(r.headers.get("location"),origin+"/"+bucket+"/"+path);
    }
  }
  assert.equal((await request("attachments","verification/secret.pdf")).status,404);
});
test("전환 전 공지와 신규 첨부는 기존 경로를 유지한다", async t => {
  process.env.SUPABASE_URL="https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY="test";
  t.mock.method(globalThis,"fetch",url=>{
    assert.ok(url.startsWith(process.env.SUPABASE_URL+"/storage/v1/object/authenticated/attachments/posts/"));
    return new Response("test");
  });
  process.env.PUBLIC_POST_PDFS="false";
  assert.equal((await request("attachments",pdf)).status,200);
  process.env.PUBLIC_POST_PDFS="true";
  assert.equal((await request("attachments","posts/new.pdf")).status,200);
});
