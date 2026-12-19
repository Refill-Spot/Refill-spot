import { z } from "zod";
import { buildStoreSearchFilter } from "./validations";

export const PUBLICATION_STATUSES = ["published", "hidden"] as const;
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

export const STORE_DATA_ISSUE_FIELDS = [
  "business_hours",
  "refill_items",
  "phone_number",
  "address",
  "publication",
  "identity",
] as const;
export type StoreDataIssueField = (typeof STORE_DATA_ISSUE_FIELDS)[number];

export const STORE_DATA_ISSUE_STATUSES = [
  "open",
  "resolved",
  "dismissed",
] as const;
export type StoreDataIssueStatus = (typeof STORE_DATA_ISSUE_STATUSES)[number];

export const ISSUE_FIELD_LABELS: Record<StoreDataIssueField, string> = {
  business_hours: "영업시간",
  refill_items: "메뉴·가격",
  phone_number: "전화번호",
  address: "주소",
  publication: "공개 여부",
  identity: "매장 식별",
};

export const ISSUE_STATUS_LABELS: Record<StoreDataIssueStatus, string> = {
  open: "확인 필요",
  resolved: "해결됨",
  dismissed: "기각됨",
};

export const CHANGE_FIELD_LABELS: Record<string, string> = {
  publication_status: "공개 상태",
  publication_reason: "비공개 사유",
  business_hours: "영업시간",
  refill_items: "메뉴·가격",
  phone_number: "전화번호",
  address: "주소",
  name: "상호명",
  position_lat: "위도",
  position_lng: "경도",
  naver_place_id: "네이버 장소 ID",
  kakao_place_id: "카카오 장소 ID",
  image_urls: "매장 사진",
};

export function formatChangeFieldLabel(field: string): string {
  return CHANGE_FIELD_LABELS[field] ?? field;
}

const positiveStoreIdSchema = z.coerce
  .number()
  .int()
  .positive("올바른 매장 ID를 입력해 주세요.")
  .max(2_147_483_647, "올바른 매장 ID를 입력해 주세요.");

const sourceEntrySchema = z
  .string()
  .trim()
  .min(1, "출처 항목은 비워둘 수 없습니다.")
  .max(500, "출처 항목은 500자 이내로 입력해 주세요.")
  .refine(
    (value) => !/[\r\n\0]/.test(value),
    "출처 항목에 줄바꿈이나 제어 문자를 포함할 수 없습니다.",
  );

const sourcesArraySchema = z
  .array(sourceEntrySchema)
  .max(10, "출처는 최대 10개까지 입력할 수 있습니다.")
  .default([]);

export const publicationUpdateSchema = z.object({
  storeId: positiveStoreIdSchema,
  status: z.enum(PUBLICATION_STATUSES),
  reason: z
    .string()
    .trim()
    .min(1, "상태 변경 사유를 입력해 주세요.")
    .max(500, "사유는 500자 이내로 입력해 주세요."),
  sources: sourcesArraySchema,
});

export const issueCreateSchema = z.object({
  storeId: positiveStoreIdSchema,
  field: z.enum(STORE_DATA_ISSUE_FIELDS),
  detail: z
    .string()
    .trim()
    .min(1, "확인 필요 내용을 입력해 주세요.")
    .max(1000, "내용은 1000자 이내로 입력해 주세요."),
  sources: sourcesArraySchema,
});

export const issueUpdateSchema = z
  .object({
    status: z.enum(STORE_DATA_ISSUE_STATUSES),
    resolution: z
      .string()
      .trim()
      .max(1000, "처리 메모는 1000자 이내로 입력해 주세요.")
      .nullable()
      .optional(),
  })
  .superRefine((value, context) => {
    const note = value.resolution?.trim() ?? "";
    if (value.status !== "open" && note.length === 0) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["resolution"],
        message: "해결 또는 기각 처리 시 처리 근거를 입력해 주세요.",
      });
    }
  });

export const adminPaginationSchema = z.object({
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const adminPublicationQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  storeId: positiveStoreIdSchema.optional(),
});

export const adminIssuesQuerySchema = adminPaginationSchema.extend({
  status: z.enum(["all", ...STORE_DATA_ISSUE_STATUSES]).default("open"),
  field: z.enum(STORE_DATA_ISSUE_FIELDS).optional(),
  storeId: positiveStoreIdSchema.optional(),
});

export const adminChangesQuerySchema = adminPaginationSchema.extend({
  storeId: positiveStoreIdSchema.optional(),
  field: z.string().trim().min(1).max(64).optional(),
  batch: z.string().trim().min(1).max(128).optional(),
});

export function parsePositiveIdParam(raw: string): number | null {
  if (!/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const value = Number(raw);
  return Number.isSafeInteger(value) && value <= 2_147_483_647 ? value : null;
}

export function normalizeSourcesText(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export function buildIssueUpdatePayload(
  input: z.infer<typeof issueUpdateSchema>,
  nowIso: string = new Date().toISOString(),
): {
  status: StoreDataIssueStatus;
  resolution: string | null;
  resolved_at: string | null;
} {
  if (input.status === "open") {
    return {
      status: "open",
      resolution: null,
      resolved_at: null,
    };
  }
  return {
    status: input.status,
    resolution: (input.resolution ?? "").trim(),
    resolved_at: nowIso,
  };
}

export function mapPublicationRpcError(error: {
  code?: string | null;
  message?: string | null;
}): { status: number; message: string } {
  switch (error.code) {
    case "42501":
      return { status: 403, message: "관리자 권한이 필요합니다." };
    case "22023":
      return {
        status: 400,
        message: "유효한 공개 상태와 변경 사유를 입력해 주세요.",
      };
    case "P0002":
      return {
        status: 409,
        message: "매장을 찾을 수 없거나 이미 요청한 공개 상태입니다.",
      };
    default:
      return {
        status: 500,
        message: "매장 공개 상태 변경 중 오류가 발생했습니다.",
      };
  }
}

export function buildAdminStoreSearchOrFilter(query: string): string {
  return buildStoreSearchFilter(query);
}

export interface AdminStoreSummary {
  id: number;
  name: string;
  address: string;
  publication_status: PublicationStatus;
}

export interface AdminHiddenStoreItem {
  id: number;
  name: string;
  address: string;
  publication_reason: string;
  hidden_at: string | null;
}

export interface AdminStoreIssueItem {
  id: number;
  store_id: number;
  field: StoreDataIssueField;
  detail: string;
  sources: string[];
  status: StoreDataIssueStatus;
  resolution: string | null;
  created_at: string;
  resolved_at: string | null;
  store: AdminStoreSummary | null;
}

export interface AdminStoreChangeItem {
  id: number;
  store_id: number;
  field: string;
  old_value: unknown;
  new_value: unknown;
  batch: string | null;
  sources: string[];
  note: string | null;
  changed_at: string;
  store: AdminStoreSummary | null;
}
