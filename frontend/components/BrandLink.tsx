import Link from "next/link";

export function BrandLink() {
  return (
    <Link className="brand" href="/" aria-label="A.V.E. home">
      <span className="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" fill="none">
          <path d="M16 6v20M6 16h20" />
          <circle cx="16" cy="16" r="13" />
        </svg>
      </span>
      <span>
        <strong>A.V.E.</strong>
        <small>Artificial Virtual Examinee</small>
      </span>
    </Link>
  );
}
