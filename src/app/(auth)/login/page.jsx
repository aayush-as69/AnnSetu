import { Suspense } from "react";
import { LoginForm } from "@/components/AuthForms";
export const metadata = { title: "Sign in" };
export default function Page() {
  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="serif text-4xl font-semibold text-forest">Sign in</h1>
      <p className="mb-8 mt-2 text-charcoal-70">Production accounts only. Demo access is separate.</p>
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
