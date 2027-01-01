import { PwaMigrationNotice } from "@/components/pwa-migration-notice";
import { Suspense, type ReactNode } from "react";

export default function Template({ children }: { children: ReactNode }) {
  return (
    <>
      <Suspense fallback={null}>
        <PwaMigrationNotice />
      </Suspense>
      {children}
    </>
  );
}
