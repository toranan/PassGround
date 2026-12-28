import { NextResponse } from "next/server";
import { readMaintenance } from "@/lib/maintenance";

// 앱이 켜질 때마다 먼저 확인하는 서비스 상태. Supabase를 쓰지 않으므로 DB가 막혀도 응답한다.
export async function GET() {
  const state = await readMaintenance();
  return NextResponse.json(
    { ok: true, maintenance: state.on, message: state.on ? state.message : null, until: state.on ? state.until : null },
    { headers: { "Cache-Control": "no-store" } }
  );
}
