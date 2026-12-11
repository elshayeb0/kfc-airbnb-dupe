import Link from 'next/link';
import { ChevronRight, House } from 'lucide-react';
import type { ReactElement } from 'react';
import styles from './breadcrumb.module.css';

interface BreadcrumbItem { label: string; href: string }
interface BreadcrumbProps { ancestors: readonly BreadcrumbItem[]; current: string }

export function Breadcrumb({ ancestors, current }: BreadcrumbProps): ReactElement {
  return <nav aria-label="Breadcrumb" className={styles.root}>
    <ol>
      <li><Link href="/" aria-label="Home" className={styles.home}><House aria-hidden="true"/></Link></li>
      {ancestors.map(item => <li key={item.href}>
        <ChevronRight aria-hidden="true" className={styles.separator}/><Link href={item.href}>{item.label}</Link>
      </li>)}
      <li><ChevronRight aria-hidden="true" className={styles.separator}/><span aria-current="page">{current}</span></li>
    </ol>
  </nav>;
}
