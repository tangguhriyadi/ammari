import { ExpenseDetail } from "@/components/expenses/expense-detail";

export default async function AdDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ExpenseDetail id={id} scope="marketing" />;
}
