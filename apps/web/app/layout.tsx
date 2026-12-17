import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";

const geist = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
});

export const metadata: Metadata = {
  title: {
    default: "MAROVE — Synchronized social listening",
    template: "%s · MAROVE",
  },
  description:
    "MAROVE is a real-time synchronized social listening web app. The M001.2 web foundation is live; the sync engine is not connected yet.",
  applicationName: "MAROVE",
};

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={geist.variable}>
      <body className="min-h-dvh bg-white font-sans text-neutral-950 antialiased">
        {children}
      </body>
    </html>
  );
}
