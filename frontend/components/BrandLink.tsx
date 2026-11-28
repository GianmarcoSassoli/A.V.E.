import Link from "next/link";

export function BrandLink() {
  return (
    <Link className="brand" href="/" aria-label="A.V.E. home">
      <span className="brand-mark" aria-hidden="true">
        {/* Open book (education) under a medical cross (health). */}
        <svg viewBox="0 0 32 32" fill="none">
          <path d="M16 3.5v7M12.5 7h7" />
          <path d="M16 16.5c-3.2-2-7.2-2.6-11-1.6v11.2c3.8-1 7.8-.4 11 1.6 3.2-2 7.2-2.6 11-1.6V14.9c-3.8-1-7.8-.4-11 1.6z" />
          <path d="M16 16.5v11.2" />
        </svg>
      </span>
      <span>
        <strong>A.V.E.</strong>
        <small>Artificial Virtual Examinee</small>
      </span>
    </Link>
  );
}
