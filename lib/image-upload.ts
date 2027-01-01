import { REVIEW_ACCOUNT_HEADER } from "./review-contract";

// Vercel은 본문이 4.5MB를 넘는 요청을 서버에 전달하지 않고 413으로 거절합니다.
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
const SHRINK_SIDES = [2560, 1920, 1280];

/** 한 번에 보낼 수 없는 큰 사진만 JPEG로 줄입니다. */
export async function shrinkImageForUpload(file: File): Promise<File> {
  if (file.size <= MAX_REQUEST_BYTES) {
    return file;
  }

  const failure = `사진 "${file.name}"의 용량을 줄이지 못했습니다. 4MB보다 작은 사진을 선택해주세요.`;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error(failure);
  }
  try {
    for (const maxSide of SHRINK_SIDES) {
      const scale = Math.min(
        1,
        maxSide / Math.max(bitmap.width, bitmap.height),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) {
        break;
      }
      // JPEG는 투명도가 없어 투명한 부분이 검게 변하지 않도록 흰 바탕에 그립니다.
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.85),
      );
      if (blob && blob.size <= MAX_REQUEST_BYTES) {
        return new File([blob], `${file.name.replace(/\.[^.]*$/, "")}.jpg`, {
          type: "image/jpeg",
        });
      }
    }
  } finally {
    bitmap.close();
  }
  throw new Error(failure);
}

/**
 * 리뷰 사진을 요청 한도에 맞게 나눠 올리고 files 순서대로 주소를 돌려줍니다.
 * 올라간 사진은 uploaded에 남아 다시 시도할 때 건너뜁니다.
 * owner는 편집을 시작한 계정이며, 로그인 계정이 바뀌면 서버가 거절합니다.
 */
export async function uploadReviewImages(
  files: File[],
  uploaded: Map<File, string>,
  signal: AbortSignal,
  owner: string,
): Promise<string[]> {
  const batches: Array<{ original: File; upload: File }[]> = [];
  let batchBytes = 0;
  for (const original of files) {
    signal.throwIfAborted();
    if (uploaded.has(original)) {
      continue;
    }
    const upload = await shrinkImageForUpload(original);
    const batch = batches.at(-1);
    if (!batch || batchBytes + upload.size > MAX_REQUEST_BYTES) {
      batches.push([{ original, upload }]);
      batchBytes = upload.size;
    } else {
      batch.push({ original, upload });
      batchBytes += upload.size;
    }
  }

  for (const batch of batches) {
    signal.throwIfAborted();
    const formData = new FormData();
    batch.forEach(({ upload }) => formData.append("images", upload));
    const response = await fetch("/api/reviews/images/upload", {
      method: "POST",
      signal,
      headers: { [REVIEW_ACCOUNT_HEADER]: owner },
      body: formData,
    });
    // 배포 환경이 직접 거절한 응답은 JSON이 아닐 수 있습니다.
    const data = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok) {
      throw new Error(
        typeof data?.error === "string"
          ? data.error
          : response.status === 413
            ? "사진 용량이 너무 커서 올리지 못했습니다. 더 작은 사진을 선택해주세요."
            : "이미지 업로드에 실패했습니다.",
      );
    }
    if (
      !Array.isArray(data?.imageUrls) ||
      data.imageUrls.length !== batch.length ||
      data.imageUrls.some(
        (url: unknown) => typeof url !== "string" || !url.trim(),
      )
    ) {
      throw new Error("이미지 업로드에 실패했습니다.");
    }
    batch.forEach(({ original }, index) =>
      uploaded.set(original, data.imageUrls[index]),
    );
  }
  return files.map((file) => uploaded.get(file)!);
}
