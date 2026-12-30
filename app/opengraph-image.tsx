import { BrandMark } from "@/components/brand-mark";
import { SITE_NAME } from "@/lib/seo";
import { ImageResponse } from "next/og";

export const alt = SITE_NAME;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        backgroundColor: "#FFF9F0",
        color: "#332118",
        fontSize: 132,
        fontWeight: 700,
        letterSpacing: -6,
        gap: 24,
      }}
    >
      <BrandMark size={184} />
      {SITE_NAME}
    </div>,
    size,
  );
}
