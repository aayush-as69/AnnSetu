"use client";
export default function GlobalError({ reset }) {
  return (
    <main id="main" className="mx-auto max-w-lg px-4 py-24 text-center" role="alert">
      <h1 className="serif text-4xl font-semibold text-forest">Something went wrong</h1>
      <p className="mt-3 text-charcoal-70">The error has been logged. You can try again.</p>
      <button className="btn btn-primary mt-6" onClick={() => reset()}>
        Try again
      </button>
    </main>
  );
}
