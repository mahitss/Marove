import type { Metadata } from "next";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

export const metadata: Metadata = {
  title: "Web health",
  description:
    "Static web-shell status for MAROVE. Live sync-server reachability is checked from the home page; this page does not test the database or YouTube playback.",
};

const checks = [
  {
    label: "Web application",
    value: "Serving pages",
    detail: "Next.js 16.5.2 App Router with the live room routes",
  },
  {
    label: "Sync engine",
    value: "Client wired",
    detail:
      "Typed WebSocket sync client, NTP clock calibration, and host-authoritative playback controls (M002.1). Live reachability is checked on the home page via GET /healthz.",
  },
  {
    label: "YouTube playback",
    value: "Client-side",
    detail:
      "YouTube IFrame Player API wrapper with drift correction; a host must load a video and browser autoplay rules may require a click.",
  },
  {
    label: "Database",
    value: "Not connected",
    detail: "Awaiting the M001.4 database foundation",
  },
] as const;

export default function HealthPage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col px-6 py-8 sm:px-10">
      <header>
        <Link
          href="/"
          aria-label="MAROVE home"
          className="inline-flex items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
        >
          <BrandMark />
          <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
            Marove
          </span>
        </Link>
      </header>

      <section className="flex flex-1 flex-col justify-center py-16">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-neutral-500">
          Web health
        </p>
        <h1 className="mt-5 text-4xl font-semibold tracking-[-0.04em] text-neutral-950 sm:text-5xl">
          Web shell is responding.
        </h1>
        <p className="mt-5 max-w-xl text-base leading-7 text-neutral-600">
          This static page confirms the Next.js web app built and can serve
          routes. It does not perform live health checks against the sync
          server, database, authentication, or YouTube playback.
        </p>

        <dl className="mt-10 divide-y divide-neutral-200 border-y border-neutral-200">
          {checks.map((check) => (
            <div
              key={check.label}
              className="grid gap-1 py-4 sm:grid-cols-[10rem_1fr] sm:gap-6"
            >
              <dt className="text-sm font-medium text-neutral-950">
                {check.label}
              </dt>
              <dd className="text-sm text-neutral-600">
                <span className="font-medium text-neutral-900">
                  {check.value}
                </span>
                <span className="block text-neutral-500">{check.detail}</span>
              </dd>
            </div>
          ))}
        </dl>

        <div className="mt-8">
          <Link
            href="/"
            className="inline-flex items-center rounded-md text-sm font-medium text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition-colors hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
          >
            ← Back to MAROVE
          </Link>
        </div>
      </section>

      <footer className="border-t border-neutral-200 py-6 text-sm text-neutral-500">
        MAROVE · Static web health · M002.1
      </footer>
    </main>
  );
}
