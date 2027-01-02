const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, PUT, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Expose-Headers": "Content-Length",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};
const reply = (status, body = null) => new Response(body, {status, headers:{...cors, "Cache-Control":"no-store"}});
const hex = bytes => Array.from(new Uint8Array(bytes), b=>b.toString(16).padStart(2,"0")).join("");

async function upload(request, env, hash) {
  const auth = request.headers.get("Authorization")?.match(/^Bearer (\d{10})\.(\d{1,8})\.([0-9a-f]{64})$/);
  if (!auth || !env.UPLOAD_KEY) return reply(403);
  const [, expires, size, signature] = auth;
  const now = Math.floor(Date.now()/1000);
  if (+expires <= now || +expires > now+660) return reply(403);
  const encode = text => new TextEncoder().encode(text);
  const key = await crypto.subtle.importKey("raw", encode(env.UPLOAD_KEY), {name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const mac = Uint8Array.from(signature.match(/../g), pair=>parseInt(pair,16));
  if (!await crypto.subtle.verify("HMAC", key, mac, encode([hash,size,expires].join(".")))) return reply(403);
  if (+size < 5 || +size > 15*1024*1024 || request.headers.get("Content-Length") !== size) return reply(413);
  if (request.headers.get("Content-Type") !== "application/pdf") return reply(415);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== +size || new TextDecoder().decode(bytes.slice(0,5)) !== "%PDF-" ||
      hex(await crypto.subtle.digest("SHA-256",bytes)) !== hash) return reply(422,"PDF 파일을 확인해 주세요.");
  await env.PDFS.put(hash,bytes);
  return reply(204);
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    const hash = url.pathname.match(/^\/pdf\/([a-f0-9]{64})\.pdf$/)?.[1];
    if (!hash) return reply(404);
    try {
      if (request.method === "OPTIONS") return reply(204);
      if (request.method === "PUT") return await upload(request,env,hash);
      if (!["HEAD","GET"].includes(request.method)) return reply(405);
      const body = await env.PDFS.get(hash,"stream");
      if (!body) return reply(404);
      if (request.method === "HEAD") await body.cancel();
      return new Response(request.method === "HEAD" ? null : body, {headers:{
        ...cors,"Content-Type":"application/pdf","Content-Disposition":"inline",
        "Cache-Control":"public, max-age=31536000, immutable",
        "Content-Security-Policy":"default-src 'none'; frame-ancestors 'self'",
      }});
    } catch {
      return reply(503,"PDF 저장소에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.");
    }
  }
};
