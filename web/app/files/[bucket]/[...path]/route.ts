import { getPublicFileOrigin, isolatedPublicFileUrl } from "@/lib/publicFileOrigin";
import migratedPdfs from "@/data/public-post-pdfs.json";
import { storageFileKind } from "@/lib/storageProxy";

// 전환한 파일은 정적 호스트 장애나 설정 누락 때도 Storage로 우회하지 않는다.
// 신규 공지와 이미지 등 이전 대상 밖의 첨부는 기존 업로드 경로를 유지한다.
const publishedPdfs = new Set<string>(migratedPdfs);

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

  const migrated = bucket === "attachments" && process.env.PUBLIC_POST_PDFS !== "false" && publishedPdfs.has(path);
  if (bucket === "past-exams" || migrated) {
    let origin: string | null;
    try {
      origin = getPublicFileOrigin();
    } catch {
      origin = null;
    }
    if (!origin) {
      return new Response("Static files unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    const download = new URL(request.url).searchParams.get("download") ?? undefined;
    const target = isolatedPublicFileUrl(origin, bucket, path, download);
    if (!target) return notFound();
    return new Response(null, {
      status: 307,
      headers: { Location: target, "Cache-Control": "public, max-age=60, s-maxage=300", "X-Robots-Tag": "noindex, nofollow" },
    });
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
