export const REPORT_REASONS = [
  { value: "spam", label: "스팸 또는 광고" },
  { value: "inappropriate", label: "부적절한 내용" },
  { value: "harassment", label: "괴롭힘 또는 욕설" },
  { value: "fake", label: "가짜 리뷰" },
  { value: "offensive", label: "혐오 발언" },
  { value: "other", label: "기타" },
];

export function reportReasonLabel(reason: string): string {
  return REPORT_REASONS.find((item) => item.value === reason)?.label ?? reason;
}
