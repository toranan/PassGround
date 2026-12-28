import { SERVICE_NOTICE } from "@/lib/featureFlags";

// 서비스 장애 중 모든 페이지 맨 위에 보이는 안내. 문구를 비우면 사라진다.
export default function ServiceNoticeBanner() {
  if (!SERVICE_NOTICE) return null;
  return (
    <div
      role="status"
      style={{ background: "#fff4e5", color: "#7a4100", borderBottom: "1px solid #ffd8a8", padding: "10px 16px", textAlign: "center", fontSize: 14, lineHeight: 1.5 }}
    >
      {SERVICE_NOTICE}
    </div>
  );
}
