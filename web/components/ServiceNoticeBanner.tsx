import { SERVICE_NOTICE } from "@/lib/featureFlags";

// 서비스 장애 중 모든 페이지 맨 위에 보이는 안내. 문구를 비우면 사라진다.
export default function ServiceNoticeBanner() {
  if (!SERVICE_NOTICE) return null;
  return (
    <div
      role="status"
      style={{ background: "linear-gradient(90deg, #eef2ff, #f5f3ff)", color: "#3730a3", borderBottom: "1px solid #c7d2fe", padding: "12px 16px", textAlign: "center", fontSize: 14, fontWeight: 500, lineHeight: 1.6, wordBreak: "keep-all" }}
    >
      {SERVICE_NOTICE}
    </div>
  );
}
