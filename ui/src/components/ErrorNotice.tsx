import type { ReactNode } from 'react';
import { useApp } from '../state/app-state';

/**
 * The daemon answers "Tool <name> not found" for a tool it does not register: that feature is not set up in its configuration.
 * That is readiness, not connectivity, so it is shown as a note rather than as an error. Entity/file "not found" errors stay alerts.
 */
export const isNotSetUp = (error: string): boolean => /Tool [a-z0-9_]+ not found/i.test(error);

/** An error from a daemon call: a readiness note when the feature is not set up, otherwise the error itself. */
export function ErrorNotice({ error }: { error: string }): ReactNode {
  const { t } = useApp();
  return isNotSetUp(error)
    ? <p className="notice" data-tone="warn" role="note">{t('common.notSetUp')}</p>
    : <p className="notice" role="alert">{t('common.error')} <bdi>{error}</bdi></p>;
}
