// 지도와 필터에서는 성공 여부와 좌표만 필요하다. 서버의 coordinateSchema와
// 범위 및 숫자 타입이 일치하는지는 coordinate-input.test.ts에서 비교한다.
export function parseCoordinates(value: unknown) {
  const invalid = { success: false } as const;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("latitude" in value) ||
    !("longitude" in value)
  ) {
    return invalid;
  }

  const { latitude, longitude } = value;
  if (
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    Math.abs(latitude) > 90 ||
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    Math.abs(longitude) > 180
  ) {
    return invalid;
  }

  return { success: true, data: { latitude, longitude } } as const;
}
