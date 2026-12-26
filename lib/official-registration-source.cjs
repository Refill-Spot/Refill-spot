// Reviewed public branch identities used by both the registration planner and the
// DiningCode-only refresh. Neither a provider prefix nor its hostname proves a branch.
const branches = new Map();
const origins = new Set();
function register(sourceId, origin, name, registryId, sourceUrl) {
  branches.set(sourceId, { origin, name, registryId, sourceUrl });
  origins.add(origin);
}

for (const [id, name, registryId] of [
  ["99", "쿠우쿠우 송파점", "3230000-101-2017-00731"],
  ["102", "쿠우쿠우 연신내점", "3110000-101-2017-00350"],
  ["106", "쿠우쿠우 골드 보라매공원점", "3190000-101-2018-00016"],
  ["157", "쿠우쿠우 노원점", "3100000-101-2023-00314"],
  ["158", "쿠우쿠우 골드 강동점", "3240000-101-2023-00482"],
]) {
  register(`qooqoo:${id}`, "qooqoo_official", name, registryId,
    `https://www.qooqoo.co.kr/bbs/board.php?bo_table=storeship&wr_id=${id}`);
}

for (const [id, name, registryId] of [
  ["31050", "63뷔페 파빌리온 더 프리미엄", "3180000-101-1985-07599"],
  ["31130", "63뷔페 파빌리온 용산", "3020000-101-2024-00608"],
]) {
  register(`skyline:${id}`, "skyline_official", name, registryId,
    `https://www.63skylinedining.com/introduction/introduction.r63?shop_idrest=${id}`);
}

for (const [id, name, registryId] of [
  ["1184859371", "두끼 건대점", "3040000-101-2008-00060"],
  ["1065014789", "고기싸롱 강서구청점", "3150000-101-2023-00424"],
]) {
  register(`place:${id}`, "branch_menu", name, registryId,
    `https://m.place.naver.com/restaurant/${id}/menu/list`);
}

for (const [id, name, registryId] of [
  ["yeoksam", "신라스테이 역삼 cafe", "3220000-101-2014-00778"],
  ["seocho", "신라스테이 서초 cafe", "3210000-101-2017-00072"],
  ["seodaemun", "신라스테이 서대문 cafe", "3120000-101-2015-00097"],
  ["guro", "신라스테이 구로 cafe", "3190000-101-2016-00007"],
  ["mapo", "신라스테이 마포 cafe", "3130000-101-2015-00568"],
  ["gwanghwamun", "신라스테이 광화문 cafe", "3000000-101-2015-00428"],
]) {
  register(`hotel:stay-${id}`, "hotel_official", name, registryId,
    `https://www.shillahotels.com/ko/shillastay/${id}/dining/cafe.do`);
}

for (const [id, name, registryId, sourceUrl] of [
  ["kings", "앰배서더 서울 풀만 더 킹스", "3010000-101-1976-06487",
    "https://grand.ambatel.com/theambassador/seoul/ko/diningView.do?dining_contents_seq=153"],
  ["spectrum", "페어몬트 앰배서더 서울 스펙트럼", "3180000-101-2021-00029",
    "https://fairmont-seoul.com/dining/spectrum/"],
  ["world-laseine", "롯데호텔 월드 라세느", "3230000-101-1988-07777",
    "https://app.lottehotel.com/world-hotel/ko/dining/restaurant-la-seine"],
  ["market-kitchen", "포시즌스 호텔 서울 더 마켓 키친", "3000000-101-2015-00334",
    "https://www.fourseasons.com/seoul/dining/menus/the-market-kitchen-festive/"],
  ["aria", "웨스틴 조선 서울 아리아", "3010000-101-1973-06774",
    "https://www.josunhotel.com/resve/dining/step0.do?diningCode=003&searchSysCode=TWC"],
  ["laseine", "더그랜드롯데 서울 라세느", "3010000-101-1989-06503",
    "https://app.lottehotel.com/seoul-grand/ko/dining/restaurant-la-seine"],
  ["parkview", "서울신라호텔 더 파크뷰", "3010000-101-1987-06673",
    "https://www.shillahotels.com/ko/theshilla/seoul/dining/restaurant/theParkview.do"],
]) {
  register(`hotel:${id}`, "hotel_official", name, registryId, sourceUrl);
}

function usesOfficialRegistrationSource(sourceId, origin) {
  return (typeof sourceId === "string" && sourceId.includes(":")) || origins.has(origin);
}

function matchesOfficialRegistrationSource(sourceId, origin, name, registryId, sourceUrl) {
  const branch = branches.get(sourceId);
  return !!branch && branch.origin === origin &&
    typeof name === "string" && name.normalize("NFKC").trim() === branch.name &&
    registryId === branch.registryId && sourceUrl === branch.sourceUrl;
}

// Operator-run price pages as [stored name, URL]; third-party map pages are excluded.
function officialRegistrationPages() {
  return [...branches.values()]
    .filter((branch) => branch.origin !== "branch_menu")
    .map((branch) => [branch.name, branch.sourceUrl]);
}

module.exports = {
  matchesOfficialRegistrationSource,
  officialRegistrationPages,
  usesOfficialRegistrationSource,
};
