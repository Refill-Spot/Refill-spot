export function MenuPriceNotice({ sourceUrl }: { sourceUrl?: string }) {
  if (!sourceUrl) {
    return <>등록된 메뉴·가격 정보가 없습니다.</>;
  }
  return (
    <>
      현재 적용 요금 확인 필요 ·{" "}
      <a
        className="underline"
        href={sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        공식 요금표 확인
      </a>
    </>
  );
}
