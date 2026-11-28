import Link from "next/link";
import { DIFFICULTY_LABEL, type Difficulty } from "@/lib/difficulty";

const LEVELS: Difficulty[] = ["easy", "medium", "hard"];

export function parseLevel(value: string | string[] | undefined): Difficulty | null {
  return typeof value === "string" && (LEVELS as string[]).includes(value) ? (value as Difficulty) : null;
}

type Props = {
  basePath: string;
  /** Other query params to keep in the links, e.g. the admin status filter. */
  keep?: Record<string, string | null>;
  allLabel?: string;
  current: Difficulty | null;
  counts: Record<Difficulty, number>;
  total: number;
};

// Filter chips as plain links (?level=easy), so the list stays a server component.
export function DifficultyFilter({ basePath, keep = {}, allLabel = "All", current, counts, total }: Props) {
  return (
    <nav className="level-filter" aria-label="Filter by difficulty">
      <Link
        href={filterHref(basePath, { ...keep, level: null })}
        className={`level-chip ${current === null ? "selected" : ""}`}
        aria-current={current === null ? "page" : undefined}
      >
        {allLabel} <span>{total}</span>
      </Link>
      {LEVELS.map((level) => (
        <Link
          key={level}
          href={filterHref(basePath, { ...keep, level })}
          className={`level-chip level-chip-${level} ${current === level ? "selected" : ""}`}
          aria-current={current === level ? "page" : undefined}
        >
          {DIFFICULTY_LABEL[level]} <span>{counts[level]}</span>
        </Link>
      ))}
    </nav>
  );
}

export function countByLevel(items: { difficulty: Difficulty | null }[]): Record<Difficulty, number> {
  const counts: Record<Difficulty, number> = { easy: 0, medium: 0, hard: 0 };
  for (const item of items) if (item.difficulty) counts[item.difficulty] += 1;
  return counts;
}

export function filterHref(basePath: string, params: Record<string, string | null>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const text = query.toString();
  return text ? `${basePath}?${text}` : basePath;
}
