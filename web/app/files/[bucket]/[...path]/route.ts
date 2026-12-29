import { getPublicFileOrigin, isolatedPublicFileUrl } from "@/lib/publicFileOrigin";
import { storageFileKind } from "@/lib/storageProxy";

// 공지 첨부·기출 파일을 합격판 주소로 내보낸다(배경은 lib/storageProxy.ts).
// Vercel CDN이 1년 캐시하므로 Supabase에서는 지역별 첫 요청 때만 받아 온다.
// 막을 수집기는 proxy.ts가 캐시보다 먼저 거른다. CDN 캐시 한도(10MB)를 넘는 파일은 매번 Supabase에서 받는다.
// authenticated 경로로 받아 두면 나중에 버킷을 비공개로 돌려도 그대로 동작한다.

type Context = { params: Promise<{ bucket: string; path: string[] }> };

function notFound(): Response {
  return new Response("Not found", { status: 404, headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } });
}

function contentDisposition(inline: boolean, download: string | null, fallbackName: string): string {
  const name = download || fallbackName;
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${download || !inline ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

async function serve(request: Request, context: Context, method: "GET" | "HEAD"): Promise<Response> {
  const { bucket, path: segments } = await context.params;
  const path = segments.join("/");
  const kind = storageFileKind(bucket, path);
  if (!kind) return notFound();

  // 기출 파일은 대역폭 제한이 없는 정적 호스트(Cloudflare)에서 내려받는다. Supabase를 거치지 않는다.
  if (bucket === "past-exams") {
    try {
      const origin = getPublicFileOrigin();
      const download = new URL(request.url).searchParams.get("download") ?? undefined;
      const target = origin && isolatedPublicFileUrl(origin, bucket, path, download);
      if (target) {
        return new Response(null, {
          status: 307,
          headers: { Location: target, "Cache-Control": "public, max-age=60, s-maxage=300", "X-Robots-Tag": "noindex, nofollow" },
        });
      }
    } catch {
      // 설정이 잘못되면 아래의 Supabase 경로로 처리한다.
    }
  }

  const supabaseUrl = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "");
  if (!supabaseUrl || !serviceKey) return new Response("Storage is not configured.", { status: 500 });

  const upstream = await fetch(`${supabaseUrl}/storage/v1/object/authenticated/${bucket}/${segments.map(encodeURIComponent).join("/")}`, {
    method,
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    cache: "no-store",
  });
  // Storage는 없는 파일에 400을 돌려준다.
  if (upstream.status === 400 || upstream.status === 404) return notFound();
  if (!upstream.ok) return new Response("Storage error", { status: 502, headers: { "Cache-Control": "no-store" } });

  const headers = new Headers({
    "Content-Type": kind.contentType,
    "Content-Disposition": contentDisposition(kind.inline, new URL(request.url).searchParams.get("download"), segments[segments.length - 1]),
    // 파일 이름에 시각·난수가 들어 있어 내용이 바뀌지 않는다.
    "Cache-Control": "public, max-age=86400, s-maxage=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
  for (const name of ["content-length", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(method === "HEAD" ? null : upstream.body, { status: 200, headers });
}

export function GET(request: Request, context: Context) {
  return serve(request, context, "GET");
}

export function HEAD(request: Request, context: Context) {
  return serve(request, context, "HEAD");
}
