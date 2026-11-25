import type { ReactNode } from 'react';
import { Mascot } from './Mascot';

/**
 * The one empty state of the window. `compact` is the in-card form (a list or table with nothing in it): one muted line, or a small
 * heading and a line, no character. The full form is for a page or card that is empty as a whole and shows the character in its
 * still pose: the animated character is kept for real daemon states (Overview, companion, wizard), so an empty list never looks busy.
 */
export function Empty({ title, text, compact = false, level = 3, children }: {
  title: string; text?: string; compact?: boolean; level?: 2 | 3; children?: ReactNode;
}): ReactNode {
  const Heading = level === 2 ? 'h2' : 'h3';
  if (compact && !text) return <p className="empty empty-compact">{title}{children}</p>;
  return (
    <div className={compact ? 'empty empty-compact' : 'empty'}>
      {compact ? null : <Mascot pose="mascot" enter="none" loop="none" />}
      <Heading className="empty-title">{title}</Heading>
      {text ? <p>{text}</p> : null}
      {children}
    </div>
  );
}
