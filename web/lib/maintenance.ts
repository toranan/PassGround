// 점검 모드 스위치. Supabase가 막혀도 읽을 수 있어야 하므로 DB가 아니라 Vercel Edge Config(우선)나 환경변수에 둔다.
// Edge Config 키 "maintenance" 값 예: {"on": true, "message": "...", "until": "2026-12-30T18:00:00+09:00"}
// 값을 바꾸면 재배포 없이 몇 초 안에 반영된다. Edge Config가 없으면 MAINTENANCE_MODE=true 환경변수(재배포 필요)를 쓴다.
import { parseMaintenance, type MaintenanceState } from "@/lib/maintenanceState";
import { MAINTENANCE_MESSAGE } from "@/lib/supabaseFetch";

export type { MaintenanceState };

const OFF: MaintenanceState = { on: false, message: MAINTENANCE_MESSAGE, until: null };

export async function readMaintenance(): Promise<MaintenanceState> {
  try {
    if (process.env.EDGE_CONFIG) {
      const { get } = await import("@vercel/edge-config");
      const raw = await get("maintenance");
      if (raw !== undefined && raw !== null) return parseMaintenance(raw, MAINTENANCE_MESSAGE);
    }
  } catch {
    // Edge Config를 못 읽어도 사이트는 계속 돌아가야 하므로 환경변수 값으로 넘어간다.
  }
  if (process.env.MAINTENANCE_MODE === "true") {
    return parseMaintenance({ on: true, message: process.env.MAINTENANCE_MESSAGE, until: process.env.MAINTENANCE_UNTIL }, MAINTENANCE_MESSAGE);
  }
  return OFF;
}
