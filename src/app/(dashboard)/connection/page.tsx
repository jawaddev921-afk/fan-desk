import { ConnectionView } from "@/features/accounts/components/ConnectionView.tsx";
import { FlashNote } from "@/components/common/FlashNote.tsx";
import { SetupCard } from "../SetupCard.tsx";

export default async function ConnectionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return (
    <div className="page">
      <FlashNote />
      <h2>Connection</h2>
      <SetupCard welcome={q.welcome === "1"} />
      <ConnectionView />
    </div>
  );
}
