import { redirect } from "next/navigation";

// Nobody registers here any more (Phase 27): family members are added in the
// portal, with Calendar access.
export default function RegisterPage() {
  redirect("/");
}
