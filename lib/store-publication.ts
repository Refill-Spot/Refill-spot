// Reviewed on 2026-11-04. Unverified information is not a closure finding.
// Preserve database records and user favorites; removal from this list requires review.
export const excludedStoreIds: readonly number[] = [
  1848, 1849, 1854, 1856, 1858, 1860, 1862, 1870, 1872, 1876, 1878, 1881, 1885,
  1895, 1908, 1911, 1917, 1922, 1924, 1938, 1941, 1944, 1945, 1955, 1956, 1960,
  1961, 1962, 1963, 1965, 1967, 1968, 1976, 1984, 1995, 1998, 2002, 2005, 2010,
  2014, 2015, 2026, 2036, 2041, 2057, 2070, 2080, 2084, 2085, 2088, 2089, 2090,
  2094, 2097, 2103, 2112, 2113, 2123, 2127, 2131, 2132, 2137, 2139, 2140, 2142,
  2147, 2148, 2149, 2155, 2158, 2159, 2162, 2163, 2164, 2165, 2166, 2175, 2177,
  2178, 2188, 2189, 2193, 2194, 2199, 2201, 2206, 2207, 2212, 2215, 2221, 2225,
  2229, 2239, 2240, 2243, 2249, 2250, 2256, 2257, 2259, 2263, 2270, 2275, 2279,
  2281,
];
const excluded = new Set(excludedStoreIds);
export function isStorePublished(id: number): boolean {
  return Number.isSafeInteger(id) && id > 0 && !excluded.has(id);
}
export const excludedStoreIdsFilter = `(${excludedStoreIds.join(",")})`;
