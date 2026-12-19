import { SiteNav, SiteFooter } from "@/components/SiteChrome";
import { fraunces } from "../fonts";

export default function SiteLayout({ children }) {
  return (
    <div className={fraunces.variable}>
      <SiteNav />
      <main id="main">{children}</main>
      <SiteFooter />
    </div>
  );
}
