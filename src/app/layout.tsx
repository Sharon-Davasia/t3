import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Nexora — Autonomous Workforce OS",
  description: "One instruction. Collective intelligence. Governed multi-agent orchestration built on the OpenCrewBot open-source foundation.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#F5F6FA",
  colorScheme: "light",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning className="h-full antialiased">
      <body suppressHydrationWarning className="h-full overflow-hidden bg-app text-ink">
        {children}
      </body>
    </html>
  );
}
