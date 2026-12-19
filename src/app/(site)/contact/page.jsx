import { ContactForm } from "@/components/AuthForms";
export const metadata = { title: "Contact" };
export default function Contact() {
  return (
    <div className="mx-auto max-w-xl px-4 py-14 sm:px-6">
      <h1 className="serif text-5xl font-semibold text-forest">Contact</h1>
      <p className="mt-3 text-charcoal-70">
        Kitchens, venues, NGOs and food-safety advisers in Greater Noida and Delhi NCR: tell us what you need. Messages
        are stored for the AnnSetu team to review.
      </p>
      <div className="mt-8">
        <ContactForm />
      </div>
    </div>
  );
}
