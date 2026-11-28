import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "A.V.E. | Clinical Conversation Simulator",
  description: "Practise patient history-taking through realistic voice conversations.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      {/* Browser extensions (e.g. Grammarly) add attributes to <body> before React loads. */}
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
