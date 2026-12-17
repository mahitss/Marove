import type { Metadata } from "next";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";

export const metadata: Metadata = {
  title: { absolute: "MAROVE — Listen together, in sync." },
  description:
    "MAROVE is a real-time synchronized social listening web app. The web foundation is live; the sync engine is offline and awaiting M001.3.",
};

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10 lg:px-12">
      <header className="flex items-center justify-between gap-4 pt-8">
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
        <p className="hidden text-xs font-medium uppercase tracking-[0.18em] text-neutral-500 sm:block">
          M001.2 · Web foundation
        </p>
      </header>

      <section className="flex flex-1 flex-col justify-center py-20 sm:py-24">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-neutral-500">
            Synchronized social listening
          </p>
          <h1 className="mt-6 text-5xl font-semibold leading-[0.95] tracking-[-0.045em] text-neutral-950 sm:text-6xl lg:text-7xl">
            Listen together.
            <br />
            <span className="text-neutral-400">Stay in sync.</span>
          </h1>
          <p className="mt-7 max-w-xl text-base leading-7 text-neutral-600 sm:text-lg sm:leading-8">
            MAROVE is a shared listening room for the web. A Host/DJ leads the
            session while listeners follow in real time, with playback running
            through the YouTube IFrame Player.
          </p>

          <div className="mt-9 flex flex-col items-start gap-4">
            <p
              role="status"
              className="inline-flex max-w-full items-start gap-2.5 rounded-2xl border border-neutral-200 bg-neutral-50 px-3.5 py-2 text-sm font-medium leading-6 text-neutral-800 sm:items-center sm:rounded-full"
            >
              <span
                aria-hidden="true"
                className="mt-2 size-2 shrink-0 rounded-full bg-amber-600 sm:mt-0"
              />
              <span>Sync engine offline — awaiting M001.3 server connection</span>
            </p>
            <p className="max-w-lg text-sm leading-6 text-neutral-500">
              Only the web foundation is live. Rooms, accounts, playback, and
              real-time synchronization are not connected yet.
            </p>
          </div>
        </div>
      </section>

      <footer className="flex flex-col gap-3 border-t border-neutral-200 py-6 text-sm text-neutral-500 sm:flex-row sm:items-center sm:justify-between">
        <p>MAROVE · Web foundation · M001.2</p>
        <Link
          href="/health"
          className="w-fit font-medium text-neutral-700 underline decoration-neutral-300 underline-offset-4 transition-colors hover:text-neutral-950 hover:decoration-neutral-950 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-neutral-950"
        >
          Web application health
        </Link>
      </footer>
    </main>
  );
}
