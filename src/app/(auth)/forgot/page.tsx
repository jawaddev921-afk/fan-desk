import { ResetPassword } from "@/features/auth/components/ResetPassword.tsx";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function ForgotPage({ searchParams }: Props) {
  const q = await searchParams;
  return <ResetPassword initialEmail={typeof q.email === "string" ? q.email : ""} />;
}
