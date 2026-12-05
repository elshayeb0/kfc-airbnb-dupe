import type { ReactElement, ReactNode } from 'react';
import { PlannerReferences } from '../../features/itineraries/references';
import '../../features/itineraries/planner.css';

export default function ItinerariesLayout({ children }: { children: ReactNode }): ReactElement {
  return <div className="planner-workspace domain-stack"><PlannerReferences>{children}</PlannerReferences></div>;
}
