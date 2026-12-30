import type { ReactNode } from 'react';

// 승인 절차가 없는 앱이므로 항상 편집할 수 있다.
export function LicensedWorkspace({ children }: { children: (editable: boolean) => ReactNode }) {
  return <>{children(true)}</>;
}
