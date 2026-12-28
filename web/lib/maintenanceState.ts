export type MaintenanceState = { on: boolean; message: string; until: string | null };

// 점검 스위치 값(Edge Config 또는 환경변수)을 안전하게 해석한다. 값이 이상하면 꺼진 상태로 본다.
export function parseMaintenance(raw: unknown, fallbackMessage: string): MaintenanceState {
  if (raw === true) return { on: true, message: fallbackMessage, until: null };
  if (!raw || typeof raw !== "object") return { on: false, message: fallbackMessage, until: null };
  const value = raw as { on?: unknown; message?: unknown; until?: unknown };
  const message = typeof value.message === "string" && value.message.trim() ? value.message.trim() : fallbackMessage;
  const until = typeof value.until === "string" && !Number.isNaN(Date.parse(value.until)) ? value.until : null;
  return { on: value.on === true, message, until };
}
