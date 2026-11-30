import type { ReactNode } from 'react';
import type { FlagId } from './registry';
import { useFlag } from './store';

/**
 * Renders `children` only when the flag is ON (for ADD flags), or only when it is OFF with
 * `unless` (for REMOVE flags: the original element stays until the flag hides it).
 *
 *   <Flag id="today.quick-actions"><QuickActions /></Flag>
 *   <Flag id="today.hide-legend" unless><Legend /></Flag>
 *   <Flag id="today.new-header" fallback={<OldHeader />}><NewHeader /></Flag>
 */
export function Flag({ id, unless = false, fallback = null, children }: { id: FlagId; unless?: boolean; fallback?: ReactNode; children: ReactNode }) {
  const on = useFlag(id);
  return <>{on !== unless ? children : fallback}</>;
}
