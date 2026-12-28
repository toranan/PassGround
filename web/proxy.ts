import { NextResponse, type NextRequest } from "next/server";
import { readMaintenance } from "@/lib/maintenance";
import { isBlockedFileFetcher } from "@/lib/storageProxy";

// 점검 중에도 응답해야 하는 API: 앱 첫 화면(점검 글을 내려 준다), 상태 확인, 관리자(점검 중에도 작업할 수 있게).
const MAINTENANCE_ALLOWED_API = ["/api/mobile/home", "/api/service-status", "/api/admin/"];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // /files/ 파일은 Vercel CDN에 캐시되므로, 캐시보다 먼저 도는 여기서 AI 수집기·스크립트를 막는다(lib/storageProxy.ts).
  if (pathname.startsWith("/files/")) {
    if (isBlockedFileFetcher(request.headers.get("user-agent"))) {
      return new NextResponse("Automated downloads are not allowed.", {
        status: 403,
        headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
      });
    }
    return NextResponse.next();
  }

  // 점검 모드: 앱이 부르는 API는 DB에 닿기 전에 한국어 503으로 끊는다.
  if (MAINTENANCE_ALLOWED_API.some((allowed) => pathname === allowed || pathname.startsWith(allowed))) {
    return NextResponse.next();
  }
  const state = await readMaintenance();
  if (!state.on) return NextResponse.next();
  return NextResponse.json(
    { ok: false, error: state.message, message: state.message, code: "service_maintenance", until: state.until },
    { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "600" } }
  );
}

export const config = {
  matcher: ["/files/:path*", "/api/:path*"],
};
