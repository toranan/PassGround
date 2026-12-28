// Supabase가 플랜 한도 초과로 프로젝트를 제한하면 402와 영어 안내문을 돌려준다.
// 서버가 이 응답을 그대로 전하면 학생에게 영어 오류가 보이므로, 한국어 점검 안내로 바꾸고 상태 코드를 503으로 낸다.
export const MAINTENANCE_MESSAGE = "더 나은 서비스를 위해 개편 작업을 진행하고 있어요. 곧 돌아올 테니 잠시 후 다시 이용해 주세요. 이용해 주셔서 감사합니다 🙏";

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

// 앱 첫 화면(/api/mobile/home)은 글 목록으로 채워진다. 점검 중이면 이 안내 글 하나를 목록에 넣어 새 앱 버전 없이도 보이게 한다.
export function maintenanceFeedItem(message: string = MAINTENANCE_MESSAGE) {
  return {
    id: "service-maintenance",
    boardSlug: "news",
    boardName: "공지",
    post: {
      id: "service-maintenance",
      title: "🛠 더 나은 서비스를 위한 개편 작업 중이에요",
      content: message,
      authorName: "합격판",
      verificationLevel: "none",
      commentCount: 0,
      likeCount: 0,
      viewCount: 0,
      timeLabel: "방금",
      createdAt: new Date().toISOString(),
      isSample: false,
    },
  };
}
