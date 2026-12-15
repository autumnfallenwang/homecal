import { redirect } from "next/navigation";

// Family members sign in to homeportal now (Phase 27). An old bookmark lands
// on the calendar, which sends a signed-out visitor to the portal and back.
export default function LoginPage() {
  redirect("/");
}
