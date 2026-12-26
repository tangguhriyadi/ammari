import { ListPageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <ListPageSkeleton action filters={4} columns={3} pagination={false} />;
}
