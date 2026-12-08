import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFICATIONS, parseNotifications } from '../../shared/contracts';
import { countdownLeft } from '../../src/approval/countdown';
import { TONES } from '../../src/approval/sound';

describe('approval countdown', () => {
  const created = '2026-12-01T14:00:00.000Z';
  const at = Date.parse(created);

  it('counts the 30 seconds down from the moment the request was made', () => {
    expect(countdownLeft(created, at, 30)).toBe(30);
    expect(countdownLeft(created, at + 1_000, 30)).toBe(29);
    expect(countdownLeft(created, at + 29_500, 30)).toBe(1);
  });

  it('is zero once the time is up and never goes negative', () => {
    expect(countdownLeft(created, at + 30_000, 30)).toBe(0);
    expect(countdownLeft(created, at + 90_000, 30)).toBe(0);
  });

  it('reads an unparseable time as zero rather than deciding late', () => {
    expect(countdownLeft('not a date', at, 30)).toBe(0);
  });
});

describe('approval window settings', () => {
  it('defaults keep the countdown off and the window at the top right, like the news toasts', () => {
    expect(DEFAULT_NOTIFICATIONS.countdown).toEqual({ enabled: false });
    expect(DEFAULT_NOTIFICATIONS.placement).toBe('top-right');
    expect(DEFAULT_NOTIFICATIONS.layout).toBe('detailed');
    expect(DEFAULT_NOTIFICATIONS.notice).toBe('focus');
  });

  it('keeps valid choices and replaces unknown ones with the defaults', () => {
    const parsed = parseNotifications({
      placement: 'top-left', layout: 'compact', notice: 'quiet', tone: 'chime',
      countdown: { enabled: true },
    });
    expect(parsed.placement).toBe('top-left');
    expect(parsed.layout).toBe('compact');
    expect(parsed.notice).toBe('quiet');
    expect(parsed.tone).toBe('chime');
    expect(parsed.countdown).toEqual({ enabled: true });

    const fallback = parseNotifications({ placement: 'sideways', layout: 'huge', notice: 'loud', tone: 'bell', countdown: { enabled: 'yes', action: 'maybe' } });
    expect(fallback.placement).toBe(DEFAULT_NOTIFICATIONS.placement);
    expect(fallback.layout).toBe(DEFAULT_NOTIFICATIONS.layout);
    expect(fallback.notice).toBe(DEFAULT_NOTIFICATIONS.notice);
    expect(fallback.tone).toBe(DEFAULT_NOTIFICATIONS.tone);
    expect(fallback.countdown).toEqual(DEFAULT_NOTIFICATIONS.countdown);
  });

  it('a countdown saved by an older version as "approve" is switched off, not turned into "deny"', () => {
    // That owner asked for approval by timeout, which no longer exists. Denying their requests after 30 seconds would be a change they
    // never chose, so the request waits for them instead. A saved "deny" keeps working, and no "action" is carried forward.
    expect(parseNotifications({ countdown: { enabled: true, action: 'approve' } }).countdown).toEqual({ enabled: false });
    expect(parseNotifications({ countdown: { enabled: true, action: 'deny' } }).countdown).toEqual({ enabled: true });
    expect(parseNotifications({ countdown: { enabled: false, action: 'approve' } }).countdown).toEqual({ enabled: false });
    expect(parseNotifications({}).countdown).toEqual({ enabled: false });
  });

  it('has a sound for every tone it offers', () => {
    expect(Object.keys(TONES).sort()).toEqual(['chime', 'tik', 'tin']);
    expect(TONES.chime.length).toBeGreaterThan(0);
  });
});
