import { NextResponse, type NextRequest } from "next/server";
import { isBlockedFileFetcher } from "@/lib/storageProxy";

// /files/ 파일은 Vercel CDN에 캐시되므로, 캐시보다 먼저 도는 여기서 AI 수집기·스크립트를 막는다(lib/storageProxy.ts).
export function proxy(request: NextRequest) {
  if (isBlockedFileFetcher(request.headers.get("user-agent"))) {
    return new NextResponse("Automated downloads are not allowed.", {
      status: 403,
      headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" },
    });
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/files/:path*",
};
