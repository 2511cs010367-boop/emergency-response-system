import type { Metadata } from "next";
import { LiveSosPage } from "./live-sos-page";

export const metadata: Metadata = {
  title: "Live SOS — PHOENIX",
  description: "Follow an active SOS on a live map as the location updates.",
};

export default function Page() {
  return <LiveSosPage />;
}
