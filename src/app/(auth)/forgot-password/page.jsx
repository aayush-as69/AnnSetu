import { Suspense } from "react";
import { ForgotForm } from "@/components/AuthForms";
export const metadata = { title: "Forgot password" };
export default function Page() {
  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="serif text-4xl font-semibold text-forest">Forgot password</h1>
      <p className="mb-8 mt-2 text-charcoal-70">We will issue a single-use reset link valid for 30 minutes.</p>
      <Suspense>
        <ForgotForm />
      </Suspense>
    </div>
  );
}
