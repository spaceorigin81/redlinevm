import type { ReactElement } from "react";

export function BrandLogo(): ReactElement {
  return (
    <svg
      width="24"
      height="20"
      viewBox="0 0 24 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id="rvm-bars-grad" x1="0" y1="0" x2="24" y2="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f4d898" />
          <stop offset="100%" stopColor="#c8913f" />
        </linearGradient>
      </defs>
      <path d="M5.2 18L9.6 2H12.9L8.5 18H5.2Z" fill="url(#rvm-bars-grad)" />
      <path d="M10.4 18L14.8 2H18.1L13.7 18H10.4Z" fill="url(#rvm-bars-grad)" opacity="0.88" />
      <path d="M0 18L4.4 2H7.7L3.3 18H0Z" fill="url(#rvm-bars-grad)" opacity="0.72" />
    </svg>
  );
}

export function GoldRingIcon(): ReactElement {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="7" cy="7" r="5.5" stroke="#e7bd64" strokeWidth="1.4" />
      <circle cx="7" cy="7" r="1.8" fill="#f7e6c4" />
    </svg>
  );
}

export function PlusIcon(): ReactElement {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path d="M6 1.5V10.5M1.5 6H10.5" stroke="#0e0904" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}
