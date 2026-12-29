"use client";

import { cx } from "../shared/ui";

export function Brand({ light = false }: { light?: boolean }) {
  return (
    <span className={cx("brand", light && "brand-light")}>
      <span className="brand-mark">
        <svg width="25" height="25" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M5 9.5C9.5 8 13 9 16 11.5C19 9 22.5 8 27 9.5V24C22.5 22.5 19 23.2 16 25.5C13 23.2 9.5 22.5 5 24V9.5Z" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M16 11.5V25" stroke="currentColor" strokeWidth="2.2" />
          <path d="M24 2.5L25.1 5.4L28 6.5L25.1 7.6L24 10.5L22.9 7.6L20 6.5L22.9 5.4L24 2.5Z" fill="currentColor" />
        </svg>
      </span>
      <span className="brand-text"><strong>智学</strong><small>Study Agent</small></span>
    </span>
  );
}
