import type { ReactElement, ReactNode } from 'react';
import { PlannerReferences } from '../../features/itineraries/references';
import '../../features/itineraries/planner.css';

export default function ItinerariesLayout({ children }: { children: ReactNode }): ReactElement {
  return <main id="main" className="planner-workspace domain-stack aero-itinerary-workspace" tabIndex={-1}><PlannerReferences>{children}</PlannerReferences></main>;
}
