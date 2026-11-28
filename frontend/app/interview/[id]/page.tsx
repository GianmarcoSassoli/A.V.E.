import type { Metadata } from "next";
import { notFound } from "next/navigation";
import InterviewRoom from "@/components/InterviewRoom";
import { getScenario } from "@/lib/scenarios";

// Scenarios come from the Flask API and uploaded cases appear at runtime.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const scenario = await getScenario((await params).id).catch(() => null);
  return { title: scenario ? `${scenario.patientName} | A.V.E.` : "A.V.E." };
}

export default async function InterviewPage({ params }: Props) {
  const scenario = await getScenario((await params).id);
  if (!scenario) notFound();
  return <InterviewRoom scenario={scenario} />;
}
