import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { normalizeStoreRefreshName } from "../lib/store-refresh";

export interface ReviewedIdentityRow {
  id: number;
  name: string;
  address: string;
  phone_number: string | null;
}

export interface ReviewedIdentityObservation {
  sourceId: string;
  status: string;
  observedAt: string;
  name?: string | null;
  address?: string | null;
  phone?: string | null;
}

interface EvidenceReference {
  artifact: string;
  pointer: string;
}

export interface ReviewedIdentityEvidence {
  storeId: number;
  currentSavedRow: ReviewedIdentityRow & { reference?: EvidenceReference };
  originalPreUpdateRow: Omit<ReviewedIdentityRow, "id"> & {
    reference?: EvidenceReference;
  };
  currentSource: ReviewedIdentityObservation & {
    references?: EvidenceReference[];
  };
  classification?: string;
  candidateIdentityCorrection?: { kind: string; sourceId: string };
}

export type ReviewedCorrectionResult =
  | { allowed: false; reason: string; updates: Record<string, never> }
  | {
      allowed: true;
      reason: string;
      sourceName: string;
      sourceAddress: string;
      updates: { name: string; address: string };
      proof: {
        suffix: string;
        geographicEvidence: string;
        normalizedPhone: string;
        productionPhoneOwnerIds: number[];
        currentSourcePhoneOwnerIds: string[];
        district: string;
        road: string;
        oldBuildingNumber: string | null;
        sourceBuildingNumber: string;
        observationAgeMs: number;
      };
    };

const expectedProductionRows = 462;
const expectedCurrentSources = 461;
const maximumAgeMs = 86_400_000;
const districts = new Set([
  "강남구",
  "강동구",
  "강북구",
  "강서구",
  "관악구",
  "광진구",
  "구로구",
  "금천구",
  "노원구",
  "도봉구",
  "동대문구",
  "동작구",
  "마포구",
  "서대문구",
  "서초구",
  "성동구",
  "성북구",
  "송파구",
  "양천구",
  "영등포구",
  "용산구",
  "은평구",
  "종로구",
  "중구",
  "중랑구",
]);
const seoulToken = /^(?:서울특별시|서울시|서울)$/;
const districtToken = /^[가-힣]+구(?:청)?$/;
const roadToken = /^[가-힣A-Za-z0-9·]+(?:대로|로|길)$/;
const buildingToken = /^\d+(?:-\d+)?$/;
const neighborhoodToken = /^([가-힣]+)동(?:\d+가)?$/;
const knownLiteralStations = new Set(["구산역", "서울역", "노원역"]);
// 서울대입구 is the real station/location label in row 2223, not a second 구.
const nonDistrictGeographicTokens = new Set(["서울대입구"]);
// Actual original neighborhood tokens in the audit, bound to their districts.
// A made-up brand ending in 동 is not a geographic token merely by spelling.
const originalNeighborhoods: Readonly<Record<string, readonly string[]>> = {
  강동구: ["천호동"],
  중랑구: ["면목동"],
  중구: ["황학동"],
  종로구: ["관철동", "동숭동"],
  은평구: ["갈현동", "응암동"],
  용산구: ["동빙고동", "동자동"],
  영등포구: ["여의도동"],
  송파구: ["잠실동", "문정동"],
  성북구: ["동선동1가"],
  성동구: ["용답동", "하왕십리동", "성수동2가", "행당동"],
  서초구: ["방배동"],
  서대문구: ["창천동"],
  마포구: ["서교동", "노고산동", "동교동", "상수동"],
  동작구: ["노량진동", "대방동", "흑석동"],
  동대문구: ["제기동", "회기동", "전농동"],
  도봉구: ["도봉동"],
  노원구: ["상계동", "월계동"],
  금천구: ["가산동"],
  구로구: ["구로동"],
  광진구: ["자양동", "화양동", "구의동"],
  관악구: ["신림동", "봉천동"],
  강서구: ["마곡동", "염창동"],
  강북구: ["수유동", "미아동"],
};
const otherRegionToken =
  /^(?:[가-힣]+(?:특별시|광역시|특별자치시|특별자치도|시|군)|경기도|강원도|충청북도|충청남도|전라북도|전라남도|경상북도|경상남도|제주도|경기|강원|충북|충남|전북|전남|경북|경남|부산|대구|인천|광주|대전|울산|세종|제주)$/;

interface GeographicAllowance {
  storeIds: readonly number[];
  suffix: string;
  district: string;
  road: string;
  originalNeighborhood: string | null;
  geographicReferent: string;
  locationRoadLabel?: string;
}

// This is a geographic review, NOT an allowlist of audit classifications or
// arbitrary literal suffixes. Every exception is tied to its actual geographic
// referent and the exact audited premises. 점/본점/호점/brand qualifiers never
// qualify. No runtime JSON can extend this list.
const geographicAllowances: readonly GeographicAllowance[] = [
  {
    storeIds: [1890],
    suffix: "청계천",
    district: "중구",
    road: "청계천로",
    originalNeighborhood: "황학동",
    geographicReferent: "청계천 / 청계천로 geographic corridor",
  },
  {
    storeIds: [1913],
    suffix: "종각",
    district: "종로구",
    road: "종로8길",
    originalNeighborhood: "관철동",
    geographicReferent: "종각역, 관철동",
  },
  {
    storeIds: [1914],
    suffix: "대학로",
    district: "종로구",
    road: "동숭길",
    originalNeighborhood: "동숭동",
    geographicReferent: "대학로 / 동숭동 cultural district",
    locationRoadLabel: "대학로",
  },
  {
    storeIds: [1921],
    suffix: "대학로",
    district: "종로구",
    road: "창경궁로",
    originalNeighborhood: null,
    geographicReferent: "대학로 district adjoining 창경궁로",
    locationRoadLabel: "대학로",
  },
  {
    storeIds: [1934],
    suffix: "연신내",
    district: "은평구",
    road: "연서로25길",
    originalNeighborhood: "갈현동",
    geographicReferent: "연신내역, 갈현동",
  },
  {
    storeIds: [1947],
    suffix: "이태원",
    district: "용산구",
    road: "녹사평대로",
    originalNeighborhood: "동빙고동",
    geographicReferent: "이태원 / 녹사평대로 geographic area",
  },
  {
    storeIds: [1985],
    suffix: "잠실새내",
    district: "송파구",
    road: "올림픽로8길",
    originalNeighborhood: "잠실동",
    geographicReferent: "잠실새내역, 잠실동",
  },
  {
    storeIds: [1990],
    suffix: "가든파이브",
    district: "송파구",
    road: "충민로",
    originalNeighborhood: "문정동",
    geographicReferent: "가든파이브 shopping complex, 문정동 충민로 66",
  },
  {
    storeIds: [2003],
    suffix: "잠실새내",
    district: "송파구",
    road: "백제고분로7길",
    originalNeighborhood: "잠실동",
    geographicReferent: "잠실새내역, 잠실동",
  },
  {
    storeIds: [2006],
    suffix: "성신여대",
    district: "성북구",
    road: "동소문로20나길",
    originalNeighborhood: "동선동1가",
    geographicReferent: "성신여대입구역, 동선동",
  },
  {
    storeIds: [2025],
    suffix: "왕십리",
    district: "성동구",
    road: "왕십리로",
    originalNeighborhood: "하왕십리동",
    geographicReferent: "왕십리 / 하왕십리동",
  },
  {
    storeIds: [2028],
    suffix: "상왕십리",
    district: "성동구",
    road: "왕십리로",
    originalNeighborhood: "하왕십리동",
    geographicReferent: "상왕십리역, 하왕십리동",
  },
  {
    storeIds: [2030],
    suffix: "왕십리",
    district: "성동구",
    road: "청계천로",
    originalNeighborhood: "하왕십리동",
    geographicReferent: "왕십리 / 하왕십리동",
  },
  {
    storeIds: [2033],
    suffix: "왕십리",
    district: "성동구",
    road: "마조로9길",
    originalNeighborhood: "행당동",
    geographicReferent: "왕십리역, 행당동",
  },
  {
    storeIds: [2056],
    suffix: "신촌",
    district: "서대문구",
    road: "연세로4길",
    originalNeighborhood: "창천동",
    geographicReferent: "신촌역, 창천동",
  },
  {
    storeIds: [2059],
    suffix: "신촌",
    district: "서대문구",
    road: "연세로9길",
    originalNeighborhood: "창천동",
    geographicReferent: "신촌역, 창천동",
  },
  {
    storeIds: [2062],
    suffix: "신촌",
    district: "서대문구",
    road: "연세로4길",
    originalNeighborhood: "창천동",
    geographicReferent: "신촌역, 창천동",
  },
  {
    storeIds: [2069],
    suffix: "신촌",
    district: "서대문구",
    road: "연세로7안길",
    originalNeighborhood: "창천동",
    geographicReferent: "신촌역, 창천동",
  },
  {
    storeIds: [2072],
    suffix: "홍대",
    district: "마포구",
    road: "어울마당로",
    originalNeighborhood: "서교동",
    geographicReferent: "홍대 / 홍익대학교 and 서교동",
  },
  {
    storeIds: [2075],
    suffix: "신촌",
    district: "마포구",
    road: "신촌로",
    originalNeighborhood: "노고산동",
    geographicReferent: "신촌역, 노고산동",
  },
  {
    storeIds: [2081],
    suffix: "홍대",
    district: "마포구",
    road: "양화로18안길",
    originalNeighborhood: "동교동",
    geographicReferent: "홍대입구역, 동교동",
  },
  {
    storeIds: [2085],
    suffix: "홍대",
    district: "마포구",
    road: "와우산로",
    originalNeighborhood: "상수동",
    geographicReferent: "홍대 / 홍익대학교 and 상수동",
  },
  {
    storeIds: [2088],
    suffix: "홍대",
    district: "마포구",
    road: "와우산로29길",
    originalNeighborhood: "서교동",
    geographicReferent: "홍대 / 홍익대학교 and 서교동",
  },
  {
    storeIds: [2098],
    suffix: "신대방삼거리",
    district: "동작구",
    road: "여의대방로24길",
    originalNeighborhood: "대방동",
    geographicReferent: "신대방삼거리역, 대방동",
  },
  {
    storeIds: [2116],
    suffix: "청량리",
    district: "동대문구",
    road: "약령시로",
    originalNeighborhood: "제기동",
    geographicReferent: "청량리역 / 제기동 약령시 area",
  },
  {
    storeIds: [2125],
    suffix: "청량리",
    district: "동대문구",
    road: "왕산로",
    originalNeighborhood: "전농동",
    geographicReferent: "청량리역, 전농동",
  },
  {
    storeIds: [2135],
    suffix: "도봉산",
    district: "도봉구",
    road: "도봉로",
    originalNeighborhood: "도봉동",
    geographicReferent: "도봉산역, 도봉동",
  },
  {
    storeIds: [2145],
    suffix: "노원역",
    district: "노원구",
    road: "상계로1길",
    originalNeighborhood: "상계동",
    geographicReferent: "노원역, 상계동",
  },
  {
    storeIds: [2151],
    suffix: "광운대",
    district: "노원구",
    road: "광운로",
    originalNeighborhood: "월계동",
    geographicReferent: "광운대학교 / 광운대역, 월계동",
  },
  {
    storeIds: [2171],
    suffix: "가산디지털단지",
    district: "금천구",
    road: "벚꽃로",
    originalNeighborhood: "가산동",
    geographicReferent: "가산디지털단지역, 가산동",
  },
  {
    storeIds: [2173],
    suffix: "구디",
    district: "구로구",
    road: "디지털로26길",
    originalNeighborhood: "구로동",
    geographicReferent: "구로디지털단지역, established abbreviation 구디",
  },
  {
    storeIds: [2182],
    suffix: "구디",
    district: "구로구",
    road: "디지털로32길",
    originalNeighborhood: "구로동",
    geographicReferent: "구로디지털단지역, established abbreviation 구디",
  },
  {
    storeIds: [2192],
    suffix: "건대",
    district: "광진구",
    road: "아차산로30길",
    originalNeighborhood: "자양동",
    geographicReferent: "건국대학교 / 건대입구역, 자양동",
  },
  {
    storeIds: [2195],
    suffix: "건대",
    district: "광진구",
    road: "아차산로31길",
    originalNeighborhood: "화양동",
    geographicReferent: "건국대학교 / 건대입구역, 화양동",
  },
  {
    storeIds: [2196],
    suffix: "건대",
    district: "광진구",
    road: "동일로22길",
    originalNeighborhood: "화양동",
    geographicReferent: "건국대학교 / 건대입구역, 화양동",
  },
  {
    storeIds: [2253],
    suffix: "미아사거리",
    district: "강북구",
    road: "월계로7나길",
    originalNeighborhood: "미아동",
    geographicReferent: "미아사거리역, 미아동",
  },
  {
    storeIds: [2260],
    suffix: "미아사거리",
    district: "강북구",
    road: "도봉로8길",
    originalNeighborhood: "미아동",
    geographicReferent: "미아사거리역, 미아동",
  },
];

function text(value: unknown): string {
  return typeof value === "string"
    ? value.normalize("NFKC").trim().replace(/\s+/g, " ")
    : "";
}

function phone(value: unknown): string | null {
  let normalized = text(value);
  if (!normalized || !/^[+\d\s().-]+$/.test(normalized)) return null;
  normalized = normalized.replace(/[\s().-]/g, "");
  if (normalized.startsWith("+82")) normalized = `0${normalized.slice(3)}`;
  return /^0[1-9]\d{7,10}$/.test(normalized) ? normalized : null;
}

function timestamp(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  )
    return NaN;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day
    ? Date.parse(value)
    : NaN;
}

function tokens(value: unknown): string[] {
  return text(value)
    .split(/[\s,()[\]{}]+/)
    .filter(Boolean);
}

function sameIdentity(
  left: Omit<ReviewedIdentityRow, "id">,
  right: Omit<ReviewedIdentityRow, "id">,
): boolean {
  return (
    left.name === right.name &&
    left.address === right.address &&
    left.phone_number === right.phone_number
  );
}

function sameObservation(
  left: ReviewedIdentityObservation,
  right: ReviewedIdentityObservation,
): boolean {
  return (
    ["sourceId", "status", "observedAt", "name", "address", "phone"] as const
  ).every((field) => left[field] === right[field]);
}

function parseAddress(
  value: unknown,
  source: boolean,
  ignoredRoadLabel?: string,
) {
  const address = text(value);
  const parts = tokens(value);
  const districtParts = parts.filter(
    (part) =>
      districtToken.test(part) && !nonDistrictGeographicTokens.has(part),
  );
  const seoulParts = parts.filter((part) => seoulToken.test(part));
  if (
    districtParts.length !== 1 ||
    seoulParts.length > 1 ||
    parts.some((part) => !seoulToken.test(part) && otherRegionToken.test(part))
  )
    return null;
  const district = districtParts[0].replace(/청$/, "");
  if (!districts.has(district)) return null;
  if (
    source &&
    (!new RegExp(
      `^(?:대한민국 )?(?:서울특별시|서울시|서울) ${district}(?: |$)`,
    ).test(address) ||
      districtParts[0] !== district ||
      seoulParts.length !== 1)
  )
    return null;
  const roadParts = parts.filter(
    (part) => roadToken.test(part) && part !== ignoredRoadLabel,
  );
  if (roadParts.length !== 1) return null;
  const road = roadParts[0];
  const roadIndex = parts.indexOf(road);
  const number = buildingToken.test(parts[roadIndex + 1] ?? "")
    ? parts[roadIndex + 1]
    : null;
  // Only the road's one building number may be bare. Floors/units are labelled.
  const ambiguousBuilding = parts.some(
    (part, index) => buildingToken.test(part) && index !== roadIndex + 1,
  );
  return {
    district,
    road,
    number,
    ambiguousBuilding,
    neighborhoods: parts.filter((part) => neighborhoodToken.test(part)),
  };
}

/** Pure, fail-closed validation. No I/O, mutation, network, or DB operations. */
export function validateReviewedCorrection(
  row: ReviewedIdentityRow,
  observation: ReviewedIdentityObservation,
  evidence: ReviewedIdentityEvidence,
  fullRows: readonly ReviewedIdentityRow[],
  fullSources: readonly ReviewedIdentityObservation[],
  now: string,
): ReviewedCorrectionResult {
  const reject = (reason: string): ReviewedCorrectionResult => ({
    allowed: false,
    reason,
    updates: {},
  });
  if (
    !row ||
    !observation ||
    !evidence?.currentSavedRow ||
    !evidence.originalPreUpdateRow ||
    !evidence.currentSource
  )
    return reject("missing-row-observation-or-original-evidence");
  if (
    fullRows.length !== expectedProductionRows ||
    fullRows.some(
      (candidate) => !candidate || !Number.isSafeInteger(candidate.id),
    ) ||
    new Set(fullRows.map((candidate) => candidate.id)).size !==
      expectedProductionRows
  )
    return reject("incomplete-or-duplicate-462-production-row-pool");
  if (
    fullSources.length !== expectedCurrentSources ||
    fullSources.some((candidate) => !candidate || !text(candidate.sourceId)) ||
    new Set(fullSources.map((candidate) => candidate.sourceId)).size !==
      expectedCurrentSources
  )
    return reject("incomplete-or-duplicate-461-current-source-pool");
  const pooledRow = fullRows.find((candidate) => candidate.id === row.id);
  if (!pooledRow || !sameIdentity(row, pooledRow))
    return reject("current-row-not-in-full-production-snapshot");
  if (
    evidence.storeId !== row.id ||
    evidence.currentSavedRow.id !== row.id ||
    !sameIdentity(row, evidence.currentSavedRow) ||
    !sameIdentity(row, evidence.originalPreUpdateRow)
  )
    return reject("original-evidence-name-address-phone-snapshot-mismatch");
  const pooledSource = fullSources.find(
    (candidate) => candidate.sourceId === observation.sourceId,
  );
  if (!pooledSource || !sameObservation(observation, pooledSource))
    return reject("observation-not-current-full-source-snapshot");
  if (!sameObservation(observation, evidence.currentSource))
    return reject("source-observation-evidence-mismatch");
  if (
    evidence.candidateIdentityCorrection &&
    evidence.candidateIdentityCorrection.sourceId !== observation.sourceId
  )
    return reject("audit-candidate-source-id-mismatch");
  if (observation.status !== "success" && observation.status !== "missing_menu")
    return reject("source-not-successful");
  const age = timestamp(now) - timestamp(observation.observedAt);
  if (!Number.isFinite(age))
    return reject("invalid-timezone-or-calendar-timestamp");
  if (age < 0) return reject("source-observation-from-future");
  if (age > maximumAgeMs)
    return reject("source-observation-older-than-24-hours");
  const exactPhone = phone(row.phone_number);
  if (!exactPhone || !phone(observation.phone))
    return reject("missing-or-invalid-complete-phone");
  if (exactPhone !== phone(observation.phone))
    return reject("complete-phone-conflict");
  const productionOwners = fullRows
    .filter((candidate) => phone(candidate.phone_number) === exactPhone)
    .map((candidate) => candidate.id);
  const sourceOwners = fullSources
    .filter((candidate) => phone(candidate.phone) === exactPhone)
    .map((candidate) => candidate.sourceId);
  if (productionOwners.length !== 1 || productionOwners[0] !== row.id)
    return reject("phone-shared-across-production-stores");
  if (sourceOwners.length !== 1 || sourceOwners[0] !== observation.sourceId)
    return reject("phone-shared-across-distinct-current-sources");
  const sourceName = text(observation.name);
  const sourceAddress = text(observation.address);
  const oldName = normalizeStoreRefreshName(row.name);
  const newName = normalizeStoreRefreshName(sourceName);
  if (!oldName || !newName || !oldName.startsWith(newName))
    return reject("complete-source-name-not-exact-legacy-prefix");
  const suffix = oldName.slice(newName.length);
  const originalTokens = tokens(evidence.originalPreUpdateRow.address);
  const allowance = geographicAllowances.find(
    (candidate) =>
      candidate.storeIds.includes(row.id) && candidate.suffix === suffix,
  );
  const oldAddress = parseAddress(
    row.address,
    false,
    allowance?.locationRoadLabel,
  );
  const newAddress = parseAddress(sourceAddress, true);
  if (!newAddress || !newAddress.number)
    return reject("source-not-complete-official-seoul-road-address");
  if (!oldAddress)
    return reject("old-address-not-one-exact-official-district-and-full-road");
  if (oldAddress.district !== newAddress.district)
    return reject("official-seoul-district-conflict");
  if (oldAddress.road !== newAddress.road)
    return reject("full-road-token-conflict");
  if (oldAddress.ambiguousBuilding || newAddress.ambiguousBuilding)
    return reject("ambiguous-extra-bare-building-number");
  if (oldAddress.number && oldAddress.number !== newAddress.number)
    return reject("building-number-conflict");
  if (
    oldAddress.neighborhoods.length &&
    newAddress.neighborhoods.length &&
    !oldAddress.neighborhoods.some((part) =>
      newAddress.neighborhoods.includes(part),
    )
  )
    return reject("explicit-neighborhood-conflict");
  let geographicEvidence = "no suffix removed; normalized full names are equal";
  if (suffix) {
    if (!/^[가-힣0-9]{2,20}$/.test(suffix))
      return reject("unbounded-or-nongeographic-name-suffix");
    const neighborhood = originalTokens.find(
      (part) =>
        originalNeighborhoods[oldAddress.district]?.includes(part) &&
        neighborhoodToken.test(part) &&
        (part === suffix || neighborhoodToken.exec(part)?.[1] === suffix),
    );
    if (neighborhood)
      geographicEvidence = `original standalone neighborhood token: ${neighborhood}`;
    else if (
      knownLiteralStations.has(suffix) &&
      originalTokens.includes(suffix)
    )
      geographicEvidence = `original standalone known station token: ${suffix}`;
    else if (
      allowance &&
      allowance.district === oldAddress.district &&
      allowance.road === oldAddress.road &&
      (!allowance.originalNeighborhood ||
        originalTokens.includes(allowance.originalNeighborhood))
    ) {
      // The landmark exception has an exact premises bound, not just a road.
      if (suffix === "가든파이브" && newAddress.number !== "66")
        return reject("geographic-landmark-premises-conflict");
      geographicEvidence = `explicit bounded geographic allowance: ${allowance.geographicReferent}`;
    } else
      return reject(
        "suffix-not-grounded-in-original-geography-or-explicit-allowance",
      );
  }
  return {
    allowed: true,
    reason: suffix
      ? "grounded-location-suffix-unique-phone-exact-district-road"
      : "exact-normalized-name-unique-phone-exact-district-road",
    sourceName,
    sourceAddress,
    updates: { name: sourceName, address: sourceAddress },
    proof: {
      suffix,
      geographicEvidence,
      normalizedPhone: exactPhone,
      productionPhoneOwnerIds: productionOwners,
      currentSourcePhoneOwnerIds: sourceOwners,
      district: oldAddress.district,
      road: oldAddress.road,
      oldBuildingNumber: oldAddress.number,
      sourceBuildingNumber: newAddress.number,
      observationAgeMs: age,
    },
  };
}

export interface RemainingIdentityDatabaseRow extends ReviewedIdentityRow {
  updated_at: string | null;
  naver_place_id?: string | null;
  kakao_place_id?: string | null;
  [field: string]: unknown;
}

const casFields = [
  "id",
  "name",
  "address",
  "phone_number",
  "updated_at",
] as const;
const placeFields = ["naver_place_id", "kakao_place_id"] as const;
type IdentityExpected = Pick<
  RemainingIdentityDatabaseRow,
  (typeof casFields)[number]
>;
type IdentityUpdates = { name: string; address: string; updated_at: string };

export interface RemainingIdentityDatabase {
  readAll(): Promise<RemainingIdentityDatabaseRow[]>;
  read(storeId: number): Promise<RemainingIdentityDatabaseRow | null>;
  compareAndSet(
    expected: IdentityExpected,
    updates: IdentityUpdates,
  ): Promise<"written" | "conflict">;
}

export interface RemainingIdentityApplyInputs {
  evidence: readonly ReviewedIdentityEvidence[];
  sources: readonly ReviewedIdentityObservation[];
  originalRows: readonly ReviewedIdentityRow[];
  savedRows: readonly ReviewedIdentityRow[];
}

export interface RemainingIdentityApplyReceipt {
  storeId: number;
  sourceId: string;
  status:
    | "planned"
    | "held"
    | "write_pending"
    | "written_unverified"
    | "applied"
    | "conflict"
    | "failed";
  reason: string;
  updates: { name: string; address: string } | Record<string, never>;
  validation: ReviewedCorrectionResult;
  attemptedAt?: string;
  verifiedAt?: string;
  expected?: IdentityExpected;
  after?: RemainingIdentityDatabaseRow;
  verificationMismatches?: string[];
  invalidatedPlaceIds?: string[];
  requiresManualReview?: boolean;
  hasVerifiedApplication?: boolean;
}

function assertFullDatabaseSnapshot(
  rows: RemainingIdentityDatabaseRow[],
): void {
  if (
    !Array.isArray(rows) ||
    rows.length !== expectedProductionRows ||
    new Set(rows.map((row) => row?.id)).size !== expectedProductionRows ||
    rows.some(
      (row) =>
        !row ||
        !Number.isSafeInteger(row.id) ||
        row.id <= 0 ||
        typeof row.name !== "string" ||
        typeof row.address !== "string" ||
        !(row.phone_number === null || typeof row.phone_number === "string") ||
        !(
          row.updated_at === null || Number.isFinite(timestamp(row.updated_at))
        ) ||
        !placeFields.every(
          (field) =>
            !Object.hasOwn(row, field) ||
            row[field] === null ||
            typeof row[field] === "string",
        ),
    )
  )
    throw new Error("fresh-full-462-database-snapshot-invalid");
}

function assertApplyScope(inputs: RemainingIdentityApplyInputs): void {
  if (
    inputs.evidence.length !== 62 ||
    new Set(inputs.evidence.map((item) => item.storeId)).size !== 62 ||
    inputs.evidence.some(
      (item) =>
        item.classification !== "actionable_identity_correction" ||
        item.candidateIdentityCorrection?.kind ===
          "retain_proven_prior_association_for_repeat_refresh",
    ) ||
    inputs.sources.length !== expectedCurrentSources ||
    new Set(inputs.sources.map((source) => source.sourceId)).size !==
      expectedCurrentSources ||
    new Set(inputs.originalRows.map((row) => row.id)).size !==
      inputs.originalRows.length ||
    inputs.savedRows.length !== expectedProductionRows ||
    new Set(inputs.savedRows.map((row) => row.id)).size !==
      expectedProductionRows
  )
    throw new Error("remaining-62-apply-scope-or-evidence-pool-invalid");
}

function originalArtifactsMatch(
  inputs: RemainingIdentityApplyInputs,
  evidence: ReviewedIdentityEvidence,
): boolean {
  const original = inputs.originalRows.find(
    (row) => row.id === evidence.storeId,
  );
  const saved = inputs.savedRows.find((row) => row.id === evidence.storeId);
  return Boolean(
    original &&
    saved &&
    sameIdentity(original, evidence.originalPreUpdateRow) &&
    sameIdentity(saved, evidence.currentSavedRow),
  );
}

function planApplyRow(
  evidence: ReviewedIdentityEvidence,
  rows: readonly RemainingIdentityDatabaseRow[],
  inputs: RemainingIdentityApplyInputs,
  now: string,
): RemainingIdentityApplyReceipt {
  const row = rows.find((candidate) => candidate.id === evidence.storeId);
  const observation = inputs.sources.find(
    (candidate) => candidate.sourceId === evidence.currentSource.sourceId,
  );
  const reject = (reason: string): ReviewedCorrectionResult => ({
    allowed: false,
    reason,
    updates: {},
  });
  const validation = !originalArtifactsMatch(inputs, evidence)
    ? reject("original-artifact-evidence-snapshot-mismatch")
    : !row || !observation
      ? reject("missing-full-snapshot-row-or-source")
      : validateReviewedCorrection(
          row,
          observation,
          evidence,
          rows,
          inputs.sources,
          now,
        );
  // A reinvocation never turns an already-normalized row into a second write.
  const alreadyCanonical =
    row &&
    observation &&
    row.name === text(observation.name) &&
    row.address === text(observation.address);
  return {
    storeId: evidence.storeId,
    sourceId: evidence.currentSource.sourceId,
    status: validation.allowed && !alreadyCanonical ? "planned" : "held",
    reason: alreadyCanonical
      ? "already-canonical-identity-no-duplicate-write"
      : validation.reason,
    updates: validation.allowed && !alreadyCanonical ? validation.updates : {},
    validation,
  };
}

export function verifyRemainingIdentityResult(
  before: RemainingIdentityDatabaseRow,
  updates: IdentityUpdates,
  after: RemainingIdentityDatabaseRow,
): { valid: boolean; mismatches: string[]; invalidatedPlaceIds: string[] } {
  const mismatches: string[] = [];
  const invalidatedPlaceIds: string[] = [];
  const identityChanged =
    before.name !== updates.name || before.address !== updates.address;
  for (const field of new Set([
    ...Object.keys(before),
    ...Object.keys(after),
  ])) {
    if (!Object.hasOwn(before, field) || !Object.hasOwn(after, field))
      mismatches.push(field);
    else if (field === "name" || field === "address") {
      if (after[field] !== updates[field]) mismatches.push(field);
    } else if (field === "updated_at") {
      if (
        !Number.isFinite(timestamp(after.updated_at)) ||
        timestamp(after.updated_at) !== timestamp(updates.updated_at)
      )
        mismatches.push(field);
    } else if (
      identityChanged &&
      placeFields.some((place) => place === field)
    ) {
      if (after[field] !== null) mismatches.push(field);
      else if (before[field] !== null) invalidatedPlaceIds.push(field);
    } else if (!isDeepStrictEqual(before[field], after[field]))
      mismatches.push(field);
  }
  return { valid: mismatches.length === 0, mismatches, invalidatedPlaceIds };
}

/** Injected storage/DB/clock: tests cannot accidentally access .env or production. */
export async function executeRemainingIdentityCorrections(
  inputs: RemainingIdentityApplyInputs,
  db: RemainingIdentityDatabase,
  options: {
    now: () => string;
    previousReceipts?: readonly RemainingIdentityApplyReceipt[];
    backup: (
      rows: RemainingIdentityDatabaseRow[],
      receipts: RemainingIdentityApplyReceipt[],
    ) => Promise<void>;
    checkpoint: (receipts: RemainingIdentityApplyReceipt[]) => Promise<void>;
  },
): Promise<RemainingIdentityApplyReceipt[]> {
  assertApplyScope(inputs);
  const before = await db.readAll();
  assertFullDatabaseSnapshot(before);
  const unfinished = new Set(
    (options.previousReceipts ?? [])
      .filter(
        (receipt) =>
          receipt.requiresManualReview ||
          ["write_pending", "written_unverified", "failed"].includes(
            receipt.status,
          ),
      )
      .map((receipt) => receipt.storeId),
  );
  const previouslyApplied = new Set(
    (options.previousReceipts ?? [])
      .filter(
        (receipt) =>
          receipt.status === "applied" ||
          receipt.hasVerifiedApplication === true,
      )
      .map((receipt) => receipt.storeId),
  );
  const receipts = inputs.evidence.map((evidence) => {
    const receipt = planApplyRow(evidence, before, inputs, options.now());
    // Canonical no-change receipts must retain application history on every run.
    if (previouslyApplied.has(receipt.storeId)) {
      receipt.hasVerifiedApplication = true;
    }
    if (unfinished.has(receipt.storeId)) {
      receipt.status = "held";
      receipt.reason =
        "previous-write-unverified-manual-review-required-no-retry";
      receipt.updates = {};
      receipt.requiresManualReview = true;
    } else if (
      previouslyApplied.has(receipt.storeId) &&
      receipt.reason !== "already-canonical-identity-no-duplicate-write"
    ) {
      receipt.status = "held";
      receipt.reason =
        "previously-applied-identity-drift-manual-review-no-repeat-write";
      receipt.updates = {};
      receipt.requiresManualReview = true;
    }
    return receipt;
  });
  // Fail closed if either durable prerequisite fails. Never write before both.
  await options.backup(before, receipts);
  await options.checkpoint(receipts);
  for (const receipt of receipts) {
    if (receipt.status !== "planned") continue;
    try {
      const current = await db.readAll();
      assertFullDatabaseSnapshot(current);
      const evidence = inputs.evidence.find(
        (item) => item.storeId === receipt.storeId,
      )!;
      const fresh = planApplyRow(evidence, current, inputs, options.now());
      const row = current.find(
        (candidate) => candidate.id === receipt.storeId,
      )!;
      if (
        fresh.status !== "planned" ||
        !isDeepStrictEqual(fresh.updates, receipt.updates) ||
        !isDeepStrictEqual(
          row,
          before.find((candidate) => candidate.id === receipt.storeId),
        )
      ) {
        receipt.status = "held";
        receipt.reason =
          fresh.status === "held"
            ? fresh.reason
            : "full-row-drift-after-backup";
        receipt.validation = fresh.validation;
        receipt.updates = {};
        await options.checkpoint(receipts);
        continue;
      }
      receipt.attemptedAt = options.now();
      if (!Number.isFinite(timestamp(receipt.attemptedAt)))
        throw new Error("execution-clock-invalid");
      receipt.expected = {
        id: row.id,
        name: row.name,
        address: row.address,
        phone_number: row.phone_number,
        updated_at: row.updated_at,
      };
      receipt.status = "write_pending";
      receipt.reason = "durable-intent-before-compare-and-set";
      await options.checkpoint(receipts);
      // A slow backup/checkpoint must not bypass the real execution-clock gate.
      const lastCheck = planApplyRow(evidence, current, inputs, options.now());
      if (
        lastCheck.status !== "planned" ||
        !isDeepStrictEqual(lastCheck.updates, receipt.updates)
      ) {
        receipt.status = "held";
        receipt.reason = lastCheck.reason;
        receipt.validation = lastCheck.validation;
        receipt.updates = {};
        await options.checkpoint(receipts);
        continue;
      }
      const updates = {
        name: receipt.updates.name!,
        address: receipt.updates.address!,
        updated_at: receipt.attemptedAt,
      };
      const outcome = await db.compareAndSet(receipt.expected, updates);
      if (outcome === "conflict") {
        receipt.status = "conflict";
        receipt.reason = "compare-and-set-conflict-no-retry";
        await options.checkpoint(receipts);
        continue;
      }
      if (outcome !== "written") throw new Error("unexpected-write-outcome");
      receipt.status = "written_unverified";
      receipt.reason = "write-confirmed-awaiting-full-row-read-back";
      await options.checkpoint(receipts);
      const after = await db.read(receipt.storeId);
      if (!after) throw new Error("post-write-full-row-missing");
      receipt.after = after;
      const verification = verifyRemainingIdentityResult(row, updates, after);
      receipt.verificationMismatches = verification.mismatches;
      receipt.invalidatedPlaceIds = verification.invalidatedPlaceIds;
      if (!verification.valid)
        throw new Error("post-write-full-row-preservation-failed");
      receipt.status = "applied";
      receipt.reason = "canonical-name-address-full-row-preservation-verified";
      receipt.verifiedAt = options.now();
      receipt.hasVerifiedApplication = true;
      await options.checkpoint(receipts);
    } catch {
      receipt.status = "failed";
      receipt.reason = "apply-aborted-unknown-or-unverified-outcome-no-retry";
      receipt.requiresManualReview = true;
      await options.checkpoint(receipts);
      throw new Error(
        "remaining-identity-apply-aborted-inspect-receipt-no-retry",
      );
    }
  }
  return receipts;
}

export function createRemainingIdentityDatabase(
  url: string,
  serviceKey: string,
  fetcher: typeof fetch = fetch,
): RemainingIdentityDatabase {
  const client = createClient(url, serviceKey, {
    db: { retry: false },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: (input, init) =>
        fetcher(input, { ...init, signal: AbortSignal.timeout(30_000) }),
    },
  });
  return {
    async readAll() {
      const rows: RemainingIdentityDatabaseRow[] = [];
      for (let offset = 0; offset < expectedProductionRows; offset += 200) {
        const { data, error, count } = await client
          .from("stores")
          .select("*", { count: "exact" })
          .order("id", { ascending: true })
          .range(offset, Math.min(offset + 199, expectedProductionRows - 1));
        const expectedPage = Math.min(200, expectedProductionRows - offset);
        if (
          error ||
          !data ||
          count !== expectedProductionRows ||
          data.length !== expectedPage
        )
          throw new Error("fresh-full-database-read-or-pagination-failed");
        rows.push(...(data as RemainingIdentityDatabaseRow[]));
      }
      assertFullDatabaseSnapshot(rows);
      return rows;
    },
    async read(id) {
      const { data, error } = await client
        .from("stores")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error("post-write-full-row-read-failed");
      return data as RemainingIdentityDatabaseRow | null;
    },
    async compareAndSet(expected, updates) {
      let query = client.from("stores").update({
        name: updates.name,
        address: updates.address,
        updated_at: updates.updated_at,
      });
      for (const field of casFields)
        query =
          expected[field] === null
            ? query.is(field, null)
            : query.eq(field, expected[field]!);
      const { data, error } = await query.select("id");
      if (error || !data) throw new Error("write-outcome-unknown-no-retry");
      if (data.length === 0) return "conflict";
      if (data.length !== 1 || data[0].id !== expected.id)
        throw new Error("unexpected-write-cardinality-no-retry");
      return "written";
    },
  };
}

interface Audit {
  scope: {
    latestAppliedBackup: string;
    latestAppliedReceipt: string;
    originalPreUpdateBackup: string;
    sourceSnapshot: string;
    freshMappingRecheck: string;
  };
  inputs: Array<{ artifact: string; sha256: string }>;
  records: ReviewedIdentityEvidence[];
}

async function main() {
  const { values } = parseArgs({
    options: {
      now: { type: "string" },
      apply: { type: "boolean", default: false },
      "config-env": { type: "string", default: ".env" },
      report: {
        type: "string",
        default: "logs/remaining-identity-applied.json",
      },
      help: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    console.log(`Usage: node --import tsx scripts/review-remaining-identities.ts [--now ISO]
  [--apply] [--config-env .env] [--report logs/remaining-identity-applied.json]
Default: pure offline review into logs/remaining-identity-validated.json; no DB or env read.
--apply loads the existing .env privately and requires SUPABASE_SERVICE_ROLE_KEY.
Apply uses the real execution clock (--now is offline-only), fresh complete 462-row
snapshots, an exclusive full backup, per-row atomic receipts, identity/updated_at CAS,
and full-row preservation checks. Only name/address/updated_at are sent as updates.
Absent place-ID columns must stay absent; existing IDs must clear on identity change.
No deployed trigger is assumed. All menus/ratings/phones/coordinates stay unchanged.
Every invocation regenerates decisions; canonical rows and unresolved prior writes
are held, never retried. No credentials or database errors are printed.`);
    return;
  }
  if (values.apply && values.now !== undefined)
    throw new Error("--now-is-offline-only-apply-requires-real-clock");
  const now = values.now ?? new Date().toISOString();
  if (!Number.isFinite(timestamp(now)))
    throw new Error("--now must be a timezone-qualified ISO timestamp");
  const auditPath = "logs/full-held-evidence-review.json";
  const outputPath = "logs/remaining-identity-validated.json";
  const inputs: Array<{ artifact: string; sha256: string }> = [];
  async function load<T>(artifact: string, expectedHash?: string): Promise<T> {
    const contents = await readFile(artifact, "utf8");
    const sha256 = createHash("sha256").update(contents).digest("hex");
    if (expectedHash && sha256 !== expectedHash)
      throw new Error(`Saved evidence changed: ${artifact}`);
    inputs.push({ artifact, sha256 });
    return JSON.parse(contents) as T;
  }
  const audit = await load<Audit>(auditPath);
  function saved<T>(artifact: string): Promise<T> {
    const receipt = audit.inputs.find((input) => input.artifact === artifact);
    if (!receipt || !/^[a-f0-9]{64}$/.test(receipt.sha256))
      throw new Error(`Missing or invalid audit input hash: ${artifact}`);
    return load<T>(artifact, receipt.sha256);
  }
  const [backup, original, daily, recheck, applied] = await Promise.all([
    saved<{ rows: ReviewedIdentityRow[] }>(audit.scope.latestAppliedBackup),
    saved<{ rows: ReviewedIdentityRow[] }>(audit.scope.originalPreUpdateBackup),
    saved<{ records: ReviewedIdentityObservation[] }>(
      audit.scope.sourceSnapshot,
    ),
    saved<{ records: ReviewedIdentityObservation[] }>(
      audit.scope.freshMappingRecheck,
    ),
    saved<{
      receipts: Array<{
        storeId: number;
        status: string;
        updates: Partial<ReviewedIdentityRow>;
      }>;
    }>(audit.scope.latestAppliedReceipt),
  ]);
  // Reconstruct only the identity fields from the last apply's saved full backup
  // and successful receipts. This is still NOT a fresh production database read.
  const fullRows = backup.rows.map((row) => {
    const receipt = applied.receipts.find(
      (item) => item.storeId === row.id && item.status === "applied",
    );
    return {
      id: row.id,
      name: receipt?.updates.name ?? row.name,
      address: receipt?.updates.address ?? row.address,
      phone_number:
        receipt?.updates.phone_number === undefined
          ? row.phone_number
          : receipt.updates.phone_number,
    };
  });
  const sources = new Map<string, ReviewedIdentityObservation>();
  const sourceReferences = new Map<string, EvidenceReference>();
  for (const [artifact, records] of [
    [audit.scope.sourceSnapshot, daily.records],
    [audit.scope.freshMappingRecheck, recheck.records],
  ] as const) {
    const seen = new Set<string>();
    for (const [index, observation] of records.entries()) {
      if (
        !text(observation.sourceId) ||
        seen.has(observation.sourceId) ||
        !Number.isFinite(timestamp(observation.observedAt))
      )
        throw new Error(`Invalid or duplicated observation in ${artifact}`);
      seen.add(observation.sourceId);
      const previous = sources.get(observation.sourceId);
      if (
        previous &&
        timestamp(previous.observedAt) === timestamp(observation.observedAt) &&
        !sameObservation(previous, observation)
      )
        throw new Error(
          `Conflicting simultaneous observations: ${observation.sourceId}`,
        );
      if (
        !previous ||
        timestamp(observation.observedAt) > timestamp(previous.observedAt)
      ) {
        sources.set(observation.sourceId, observation);
        sourceReferences.set(observation.sourceId, {
          artifact,
          pointer: `/records/${index}`,
        });
      }
    }
  }
  const fullSources = [...sources.values()];
  if (
    fullRows.length !== expectedProductionRows ||
    fullSources.length !== expectedCurrentSources
  )
    throw new Error(
      "Expected the complete 462-row / 461-distinct-current-source snapshots",
    );
  const subset = audit.records
    .map((evidence, index) => ({ evidence, index }))
    .filter(
      ({ evidence }) =>
        evidence.classification === "actionable_identity_correction" &&
        evidence.candidateIdentityCorrection?.kind !==
          "retain_proven_prior_association_for_repeat_refresh",
    );
  if (
    audit.records.filter(
      (record) => record.classification === "actionable_identity_correction",
    ).length !== 78 ||
    audit.records.filter(
      (record) =>
        record.candidateIdentityCorrection?.kind ===
        "retain_proven_prior_association_for_repeat_refresh",
    ).length !== 16
  )
    throw new Error(
      "Expected the audited 78 actionable cases with exactly 16 separately owned prior associations",
    );
  if (
    subset.length !== 62 ||
    new Set(subset.map(({ evidence }) => evidence.storeId)).size !== 62
  )
    throw new Error(
      "Expected exactly 62 unique remaining actionable audit cases, excluding the separately owned 16",
    );
  if (values.apply) {
    const reportPath = resolve(values.report!);
    if (
      [
        outputPath,
        values["config-env"]!,
        ...inputs.map((input) => input.artifact),
      ].some((path) => resolve(path) === reportPath)
    )
      throw new Error(
        "apply-report-must-not-overwrite-inputs-or-offline-review",
      );
    const applyInputs: RemainingIdentityApplyInputs = {
      evidence: subset.map(({ evidence }) => evidence),
      sources: fullSources,
      originalRows: original.rows,
      savedRows: backup.rows,
    };
    let previous:
      { runId: string; receipts: RemainingIdentityApplyReceipt[] } | undefined;
    try {
      const parsed = JSON.parse(await readFile(reportPath, "utf8"));
      const statuses = [
        "planned",
        "held",
        "write_pending",
        "written_unverified",
        "applied",
        "conflict",
        "failed",
      ];
      if (
        parsed.version !== 1 ||
        parsed.kind !== "remaining_62_identity_apply" ||
        parsed.mode !== "apply" ||
        typeof parsed.runId !== "string" ||
        !Array.isArray(parsed.receipts) ||
        parsed.receipts.length !== 62 ||
        new Set(
          parsed.receipts.map(
            (receipt: RemainingIdentityApplyReceipt) => receipt.storeId,
          ),
        ).size !== 62 ||
        parsed.receipts.some(
          (receipt: RemainingIdentityApplyReceipt) =>
            !statuses.includes(receipt.status) ||
            !applyInputs.evidence.some(
              (item) =>
                item.storeId === receipt.storeId &&
                item.currentSource.sourceId === receipt.sourceId,
            ),
        )
      )
        throw new Error(
          "previous-apply-receipt-invalid-do-not-discard-unknown-writes",
        );
      previous = parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new Error(
          "previous-apply-receipt-unreadable-or-invalid-no-retry",
        );
    }
    try {
      process.loadEnvFile(values["config-env"]!);
    } catch {
      throw new Error("apply-environment-file-unavailable");
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !serviceKey)
      throw new Error("apply-requires-supabase-url-and-service-role-key");
    const db = createRemainingIdentityDatabase(url, serviceKey);
    const generatedAt = new Date().toISOString();
    const runId = `${generatedAt.replace(/[:.]/g, "-")}-${randomUUID()}`;
    const backupPath = `${reportPath}.${runId}.backup.json`;
    const receipts = await executeRemainingIdentityCorrections(
      applyInputs,
      db,
      {
        now: () => new Date().toISOString(),
        previousReceipts: previous?.receipts,
        async backup(rows, plan) {
          await writeFile(
            backupPath,
            `${JSON.stringify(
              {
                version: 1,
                runId,
                createdAt: generatedAt,
                mode: "apply",
                rows,
                inputs,
                evidence: applyInputs.evidence,
                sources: fullSources,
                plan,
              },
              null,
              2,
            )}\n`,
            { flag: "wx", mode: 0o600 },
          );
        },
        async checkpoint(receipts) {
          const counts = Object.fromEntries(
            [
              "planned",
              "held",
              "write_pending",
              "written_unverified",
              "applied",
              "conflict",
              "failed",
            ].map((status) => [
              status,
              receipts.filter((receipt) => receipt.status === status).length,
            ]),
          );
          const temporary = `${reportPath}.${runId}.tmp`;
          await writeFile(
            temporary,
            `${JSON.stringify(
              {
                version: 1,
                kind: "remaining_62_identity_apply",
                mode: "apply",
                runId,
                previousRunId: previous?.runId,
                generatedAt,
                updatedAt: new Date().toISOString(),
                backup: backupPath,
                inputs,
                counts,
                all62Accounted:
                  receipts.length === 62 &&
                  new Set(receipts.map((receipt) => receipt.storeId)).size ===
                    62,
                allowedUpdateFields: ["name", "address", "updated_at"],
                receipts,
              },
              null,
              2,
            )}\n`,
            { flag: "wx", mode: 0o600 },
          );
          await rename(temporary, reportPath);
        },
      },
    );
    console.log(
      JSON.stringify({
        report: reportPath,
        backup: backupPath,
        reviewed: receipts.length,
        applied: receipts.filter((receipt) => receipt.status === "applied")
          .length,
        held: receipts.filter((receipt) => receipt.status === "held").length,
        conflicts: receipts.filter((receipt) => receipt.status === "conflict")
          .length,
      }),
    );
    return;
  }
  const records = subset.map(({ evidence, index }) => {
    const row = fullRows.find((candidate) => candidate.id === evidence.storeId);
    const observation = fullSources.find(
      (candidate) => candidate.sourceId === evidence.currentSource.sourceId,
    );
    const originalIndex = original.rows.findIndex(
      (candidate) => candidate.id === evidence.storeId,
    );
    const backupIndex = backup.rows.findIndex(
      (candidate) => candidate.id === evidence.storeId,
    );
    // Re-read the original artifacts, not merely the audit's copied assertions.
    const snapshotMatches =
      originalIndex >= 0 &&
      backupIndex >= 0 &&
      sameIdentity(
        original.rows[originalIndex],
        evidence.originalPreUpdateRow,
      ) &&
      sameIdentity(backup.rows[backupIndex], evidence.currentSavedRow);
    const validation: ReviewedCorrectionResult = !snapshotMatches
      ? {
          allowed: false,
          reason: "original-artifact-evidence-snapshot-mismatch",
          updates: {},
        }
      : !row || !observation
        ? {
            allowed: false,
            reason: "missing-full-snapshot-row-or-source",
            updates: {},
          }
        : validateReviewedCorrection(
            row,
            observation,
            evidence,
            fullRows,
            fullSources,
            now,
          );
    return {
      storeId: evidence.storeId,
      sourceId: observation?.sourceId ?? evidence.currentSource.sourceId,
      auditKind: evidence.candidateIdentityCorrection?.kind,
      ...validation,
      preserveStoredPhone: row?.phone_number ?? null,
      expectedOriginal: row
        ? {
            name: row.name,
            address: row.address,
            phone_number: row.phone_number,
          }
        : null,
      evidenceReferences: {
        audit: { artifact: auditPath, pointer: `/records/${index}` },
        productionSnapshot: {
          artifact: audit.scope.latestAppliedBackup,
          pointer: `/rows/${backupIndex}`,
        },
        originalSnapshot: {
          artifact: audit.scope.originalPreUpdateBackup,
          pointer: `/rows/${originalIndex}`,
        },
        source: sourceReferences.get(evidence.currentSource.sourceId) ?? null,
        latestApplyReceipt: audit.scope.latestAppliedReceipt,
      },
      observedAt: observation?.observedAt ?? null,
      productionWriteAuthorized: false,
    };
  });
  const allowed = records.filter((record) => record.allowed);
  const receipt = {
    version: 1,
    kind: "offline_recomputed_remaining_62_identity_corrections",
    reviewOnly: true,
    validatedAt: now,
    validatedAtIsHostClockNotAuthenticatedEventTime: true,
    productionWritesPerformed: false,
    networkRequestsPerformed: false,
    testsOrGatesRun: false,
    outputArtifact: outputPath,
    productionSnapshotIsSavedBackupPlusSuccessfulReceiptNotFreshDatabaseRead: true,
    productionSnapshotRows: fullRows.length,
    distinctCurrentSources: fullSources.length,
    accounting: {
      required: 62,
      reviewed: records.length,
      uniqueStoreIds: new Set(records.map((record) => record.storeId)).size,
      all62Accounted: records.length === 62,
      allowed: allowed.length,
      rejected: records.length - allowed.length,
      allowedStoreIds: allowed.map((record) => record.storeId),
      rejectedStoreIds: records
        .filter((record) => !record.allowed)
        .map((record) => record.storeId),
      excludedRepeatRefreshRegressionCount: audit.records.filter(
        (record) =>
          record.candidateIdentityCorrection?.kind ===
          "retain_proven_prior_association_for_repeat_refresh",
      ).length,
    },
    allowedUpdateFields: ["name", "address"],
    preservedFields: [
      "phone_number",
      "refill_items",
      "naver_rating",
      "kakao_rating",
      "open_hours",
      "break_time",
      "coordinates",
      "place_ids",
    ],
    nextRequiredEvidence:
      "Parent tests and a fresh full production/source snapshot; revalidate and use a separate guarded compare-and-swap applicator. This artifact does not authorize writes.",
    inputs,
    records,
  };
  await writeFile(outputPath, `${JSON.stringify(receipt, null, 2)}\n`, "utf8");
  console.log(
    JSON.stringify({
      outputArtifact: outputPath,
      ...receipt.accounting,
      productionWritesPerformed: false,
    }),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
