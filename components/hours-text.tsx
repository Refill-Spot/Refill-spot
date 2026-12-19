import { Fragment } from "react";

// Renders one day's hours so lines break between time ranges, never inside one.
// The separating space stays outside the nowrap span so it remains a break point.
export function HoursText({ segments }: { segments: string[] }) {
  return (
    <>
      {segments.map((segment, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          <span className="whitespace-nowrap">{segment}</span>
        </Fragment>
      ))}
    </>
  );
}
