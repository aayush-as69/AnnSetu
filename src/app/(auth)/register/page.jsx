import { Suspense } from "react";
import { RegisterForm } from "@/components/AuthForms";
export const metadata = { title: "Create your account" };
export default function Page() {
  return (
    <div className="mx-auto max-w-md px-4 py-12">
      <h1 className="serif text-4xl font-semibold text-forest">Create your account</h1>
      <p className="mb-8 mt-2 text-charcoal-70">Join as a donor, NGO / shelter or volunteer.</p>
      <Suspense>
        <RegisterForm />
      </Suspense>
    </div>
  );
}
