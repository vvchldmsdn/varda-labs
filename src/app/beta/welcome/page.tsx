import { redirect } from "next/navigation";

export default function WelcomePage() {
  redirect("/portfolio/onboarding?step=welcome");
}
