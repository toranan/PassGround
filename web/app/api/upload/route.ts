import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { getSiteUrl } from "@/lib/siteUrl";
import { storageProxyUrl } from "@/lib/storageProxy";

async function ensureAttachmentsBucket(admin: ReturnType<typeof getSupabaseAdmin>): Promise<string | null> {
  const { data: bucket, error: bucketError } = await admin.storage.getBucket("attachments");

  if (bucketError) {
    const message = bucketError.message || "";
    const isNotFound = /not found|does not exist/i.test(message);
    if (!isNotFound) {
      return message || "attachments 버킷 조회에 실패했습니다.";
    }

    const { error: createError } = await admin.storage.createBucket("attachments", { public: true });
    if (createError && !/already exists/i.test(createError.message || "")) {
      return createError.message || "attachments 버킷 생성에 실패했습니다.";
    }
    return null;
  }

  if (bucket && bucket.public === false) {
    const { error: updateError } = await admin.storage.updateBucket("attachments", { public: true });
    if (updateError) {
      return updateError.message || "attachments 버킷 공개 설정에 실패했습니다.";
    }
  }

  return null;
}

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
    const fileExt = file.name.split(".").pop() || "jpg";
    const filename = `${timestamp}-${Math.random().toString(36).substring(7)}.${fileExt}`;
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

    // 게시글 첨부는 합격판 주소로(lib/storageProxy.ts). 인증 서류는 /files/로 내보내지 않으므로 기존 주소를 쓴다.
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
