import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Real-time D-ID Avatar",
  description: "Have a live voice conversation with a streaming D-ID agent.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
