import type { Metadata } from "next";
import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { RoomClient } from "./room-client";

export const metadata: Metadata = {
  title: "Live room",
  description:
    "A synchronized MAROVE listening room with host-led YouTube playback.",
};

type RoomPageProps = {
  params: Promise<{ code: string }>;
};

async function RoomRoute({ params }: RoomPageProps) {
  const { code } = await params;
  return <RoomClient code={code} />;
}

function RoomLoading() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-6 sm:px-10">
      <header className="flex items-center gap-3 pt-8">
        <BrandMark />
        <span className="text-sm font-semibold uppercase tracking-[0.22em] text-neutral-950">
          Marove
        </span>
      </header>
      <p className="mt-16 text-sm text-neutral-500">Loading room…</p>
    </main>
  );
}

export default function RoomPage({ params }: RoomPageProps) {
  return (
    <Suspense fallback={<RoomLoading />}>
      <RoomRoute params={params} />
    </Suspense>
  );
}
