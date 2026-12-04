import { NextResponse } from "next/server";
import { sendNewsPush } from "@/lib/apns";
import { getBearerToken, getUserByAccessToken, isAdminUser } from "@/lib/authServer";

// 글을 올리지 않고 최신뉴스 알림만 보낸다(오늘 마감 안내처럼 글로 남길 필요 없는 알림).
export async function POST(request: Request) {
  const user = await getUserByAccessToken(getBearerToken(request));
  if (!user) return NextResponse.json({ error: "로그인이 필요합니다." }, { status: 401 });
  if (!(await isAdminUser(user.id, user.email))) {
    return NextResponse.json({ error: "관리자 권한이 필요합니다." }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { message?: unknown } | null;
  const message = typeof body?.message === "string" ? body.message.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (!message) return NextResponse.json({ error: "알림 문구를 입력해줘." }, { status: 400 });

  const result = await sendNewsPush({ title: message });
  return NextResponse.json({ ok: true, ...result });
}
