// Supabase가 플랜 한도 초과로 프로젝트를 제한하면 402와 영어 안내문을 돌려준다.
// 서버가 이 응답을 그대로 전하면 학생에게 영어 오류가 보이므로, 한국어 점검 안내로 바꾸고 상태 코드를 503으로 낸다.
export const MAINTENANCE_MESSAGE = "현재 서버 점검 중입니다. 곧 복구됩니다. 잠시 후 다시 이용해 주세요.";

export function isRestrictedBody(status: number, body: string): boolean {
  return status === 402 && /restricted due to the following violations/i.test(body);
}

export const supabaseFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (response.status !== 402) return response;
  const body = await response.clone().text().catch(() => "");
  if (!isRestrictedBody(response.status, body)) return response;
  return new Response(JSON.stringify({ message: MAINTENANCE_MESSAGE, error: MAINTENANCE_MESSAGE, code: "service_maintenance" }), {
    status: 503,
    headers: { "Content-Type": "application/json", "Retry-After": "600", "Cache-Control": "no-store" },
  });
};
