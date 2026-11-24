import { useEffect, useRef, type ReactNode } from 'react';
import { playMascot } from '../motion/mascot';
import type { Enter, Loop, Pose } from '../state/mascot-state';

// The files are the official NASai images, copied unmodified by scripts/sync-assets.mjs (hash-checked). Never edited, recoloured or redrawn.
const FILES: Record<Pose, string> = {
  mascot: 'nasai-mascot.png', thinking: 'nasai-thinking.png', working: 'nasai-working.png', success: 'nasai-success.png', attention: 'nasai-attention.png',
};

export const poseUrl = (pose: Pose): string => `${import.meta.env.BASE_URL}nasai/${FILES[pose]}`;

export function Mascot({ pose, enter, loop }: { pose: Pose; enter: Enter; loop: Loop }): ReactNode {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const element = image.current;
    return element ? playMascot(element, enter, loop) : undefined;
  }, [pose, enter, loop]);
  // Decorative: the state is always written out next to it, so the image has no text alternative of its own.
  return (
    <div className="mascot" data-pose={pose} data-loop={loop}>
      <img ref={image} src={poseUrl(pose)} alt="" draggable={false} />
    </div>
  );
}
