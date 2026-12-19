import { Suspense } from "react";
import { ResetForm } from "@/components/AuthForms";
export const metadata = { title: "Choose a new password" };
export default function Page() {
  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="serif text-4xl font-semibold text-forest">Choose a new password</h1>
      <p className="mb-8 mt-2 text-charcoal-70">Reset links are single-use.</p>
      <Suspense>
        <ResetForm />
      </Suspense>
    </div>
  );
}
