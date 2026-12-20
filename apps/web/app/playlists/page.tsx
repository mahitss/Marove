import type { Metadata } from "next";
import { PlaylistsClient } from "./playlists-client";

export const metadata: Metadata = {
  title: "Playlists · MAROVE",
  description:
    "Create and manage your personal YouTube playlists and load them into a MAROVE listening room.",
};

export default function PlaylistsPage() {
  return <PlaylistsClient />;
}
