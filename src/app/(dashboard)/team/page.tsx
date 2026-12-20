import { Suspense } from "react";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { TeamPanel } from "@/features/accounts/components/TeamPanel.tsx";

export default function TeamPage() {
  return (
    <div className="page team-page">
      <FlashNote />
      <Suspense><TeamPanel /></Suspense>
    </div>
  );
}
