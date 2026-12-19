import { redirect } from "next/navigation";
import { T } from "@/components/Language";
import MapView from "@/components/views/MapView";
import Link from "next/link";
import { demoEnabled } from "@/server/config";
export const dynamic = "force-dynamic";
export default function PublicMap() {
  if (!demoEnabled()) redirect("/");
  return (
    <article className="mx-auto max-w-6xl px-5 py-10">
      <h1 className="serif text-4xl">
        <T>Operations map (demo)</T>
      </h1>
      <p className="my-4">
        Fictional NCR rescues, refreshed every 60 seconds. Lines join pickup and recipient; nobody is GPS-tracked.{" "}
        <Link className="underline" href="/demo">
          Start or reset a demo
        </Link>
      </p>
      {demoEnabled() ? <MapView endpoint="/demo/map" /> : <p>Public demo is disabled.</p>}
    </article>
  );
}
