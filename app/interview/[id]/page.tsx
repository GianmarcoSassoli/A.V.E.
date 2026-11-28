import type { Metadata } from "next";
import { notFound } from "next/navigation";
import InterviewRoom from "@/components/InterviewRoom";
import { SCENARIOS, getScenario } from "@/lib/scenarios";

type Props = { params: Promise<{ id: string }> };

export function generateStaticParams() {
  return SCENARIOS.map((scenario) => ({ id: scenario.id }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const scenario = getScenario((await params).id);
  return { title: scenario ? `${scenario.patientName} | A.V.E.` : "A.V.E." };
}

export default async function InterviewPage({ params }: Props) {
  const scenario = getScenario((await params).id);
  if (!scenario) notFound();
  return <InterviewRoom scenario={scenario} />;
}
