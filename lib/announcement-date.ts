type DateStyle = "ko" | "date" | "minute" | "short";

const two = (n: number) => String(n).padStart(2, "0");

export function announcementDate(value: string, style: DateStyle) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value;
  }

  // Match yyyy (year of era) and the viewer's local time.
  const year = d.getFullYear();
  const yyyy = String(year > 0 ? year : 1 - year).padStart(4, "0");
  const month = two(d.getMonth() + 1);
  const day = two(d.getDate());
  if (style === "ko") {
    return `${yyyy}년 ${month}월 ${day}일`;
  }
  const date = `${month}-${day}`;
  if (style === "date") {
    return `${yyyy}-${date}`;
  }
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return style === "short" ? `${date} ${time}` : `${yyyy}-${date} ${time}`;
}
