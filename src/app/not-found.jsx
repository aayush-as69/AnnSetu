import Link from "next/link";
export default function NotFound() {
  return (
    <main id="main" className="mx-auto max-w-lg px-4 py-24 text-center">
      <h1 className="serif text-5xl font-semibold text-forest">Page not found</h1>
      <p className="mt-3 text-charcoal-70">That page does not exist.</p>
      <Link href="/" className="btn btn-primary mt-6">
        Back to AnnSetu
      </Link>
    </main>
  );
}
