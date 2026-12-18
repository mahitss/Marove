import type { Metadata, Viewport } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import { cn } from "@/lib/utils";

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
    "MAROVE is a real-time synchronized social listening web app. Create a room, share the code, and keep YouTube playback in sync with the Go sync server.",
  applicationName: "MAROVE",
};

export const viewport: Viewport = {
  colorScheme: "light",
  themeColor: "#ffffff",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={cn(geist.variable)} suppressHydrationWarning>
      <head>
        {/* Apply persisted theme before hydration to avoid a flash of the wrong theme. */}
        <script
          id="marove-theme-init"
          dangerouslySetInnerHTML={{
            __html: `
              (() => {
                try {
                  const theme = localStorage.getItem('marove:theme');
                  if (theme === 'dark') {
                    document.documentElement.classList.add('dark');
                  }
                } catch {}
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-dvh bg-background text-foreground antialiased">
        {children}
      </body>
    </html>
  );
}
