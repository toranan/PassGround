import { ensureAttachmentsBucket } from "@/lib/attachmentsBucket";
import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { getSiteUrl } from "@/lib/siteUrl";
import { storageProxyUrl } from "@/lib/storageProxy";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const usageRaw = formData.get("usage");
    const usage = typeof usageRaw === "string" ? usageRaw.trim() : "post";

    if (!file) {
      return NextResponse.json({ error: "파일이 없습니다." }, { status: 400 });
    }

    const isVerification = usage === "verification";
    const allowedTypes = isVerification
      ? ["image/jpeg", "image/png", "image/gif", "image/webp"]
      : [
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
          "application/pdf",
          "application/msword",
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          "application/vnd.ms-excel",
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/vnd.ms-powerpoint",
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          "application/zip",
          "application/x-zip-compressed",
          "text/plain",
        ];
    const ext = file.name.split(".").pop()?.toLowerCase();
    const isPostHwp = !isVerification && ext === "hwp";
    if (!allowedTypes.includes(file.type) && !isPostHwp) {
      return NextResponse.json({ error: "지원하지 않는 파일 형식입니다." }, { status: 400 });
    }

    const maxSize = 15 * 1024 * 1024;
    if (file.size > maxSize) {
      return NextResponse.json({ error: "파일 크기는 15MB 이하여야 합니다." }, { status: 400 });
    }

    const admin = getSupabaseAdmin();
    const bucketError = await ensureAttachmentsBucket(admin);
    if (bucketError) {
      return NextResponse.json(
        { error: `스토리지 버킷 설정 오류: ${bucketError}` },
        { status: 500 }
      );
    }

    const timestamp = Date.now();
    const fileExt = isVerification
      ? ({ "image/jpeg":"jpg", "image/png":"png", "image/gif":"gif", "image/webp":"webp" }[file.type] || "jpg")
      : ext || "bin";
    const filename = `${timestamp}-${crypto.randomUUID()}.${fileExt}`;
    const folder = isVerification ? "verification" : "posts";
    const filepath = `${folder}/${filename}`;

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { error: uploadError } = await admin.storage.from("attachments").upload(filepath, buffer, {
      contentType: file.type,
      upsert: false,
    });

    if (uploadError) {
      console.error("[Upload] Error:", uploadError);
      return NextResponse.json({ error: uploadError.message }, { status: 400 });
    }

    // 게시글 첨부는 합격판 주소로(lib/storageProxy.ts). 인증 서류는 저장 위치만 기록하고 관리자 조회 시 서명한다.
    const url = isVerification
      ? admin.storage.from("attachments").getPublicUrl(filepath).data.publicUrl
      : storageProxyUrl(getSiteUrl(), "attachments", filepath);

    return NextResponse.json({
      ok: true,
      url,
      filename: file.name,
      usage: isVerification ? "verification" : "post",
    });
  } catch (error) {
    console.error("[Upload] Server error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "업로드 실패" },
      { status: 500 }
    );
  }
}
