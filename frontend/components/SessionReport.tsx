"use client";

import { useRouter } from "next/navigation";
import FeedbackReportView from "@/components/FeedbackReport";
import type { FeedbackReport, FeedbackTurn } from "@/lib/feedback";
import type { Scenario } from "@/lib/scenarios";

type Props = { scenario: Scenario; turns: FeedbackTurn[]; report: FeedbackReport };

/** A saved session's feedback report, shown the same way as right after an interview. */
export function SessionReport({ scenario, turns, report }: Props) {
  const router = useRouter();
  return (
    <FeedbackReportView
      scenario={scenario}
      turns={turns}
      state={{ status: "ready", report, totalMs: report.meta.server_ms }}
      onRetry={() => router.refresh()}
      onRestart={() => router.push(`/interview/${scenario.id}`)}
    />
  );
}
