import type { Metadata } from "next";
import { notFound } from "next/navigation";
import InterviewRoom from "@/components/InterviewRoom";
import { getScenario } from "@/lib/scenarios";

// Uploaded cases appear at runtime, so this page is rendered per request.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const scenario = getScenario((await params).id);
  return { title: scenario ? `${scenario.patientName} | A.V.E.` : "A.V.E." };
}

export default async function InterviewPage({ params }: Props) {
  const scenario = getScenario((await params).id);
  if (!scenario) notFound();
  return <InterviewRoom scenario={scenario} />;
}
