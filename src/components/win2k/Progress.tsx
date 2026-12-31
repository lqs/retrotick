import { useLayoutEffect, useRef, useState } from 'preact/hooks';

interface ProgressProps {
  /** 0-100 for a determinate bar; null for indeterminate (blocks that move along). */
  percent: number | null;
  /** One solid bar instead of blocks (PBS_SMOOTH) */
  smooth?: boolean;
}

const BAR_COLOR = '#0A246A', FACE_COLOR = '#D4D0C8';
const BLOCK_GAP = 2, MOVING_BLOCKS = 5, SECONDS_PER_STEP = 0.1;

/**
 * Progress bar of the common controls. It grows by whole blocks, two thirds as
 * wide as they are high, and all sizes are whole pixels, so that nothing that
 * has been drawn moves or changes when the bar goes on.
 */
export function Progress({ percent, smooth }: ProgressProps) {
  const inside = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const width = inside.current?.clientWidth ?? 0, height = inside.current?.clientHeight ?? 0;
    // A hidden bar has no size; it keeps the one it had
    if (width && height && (width !== size.width || height !== size.height)) setSize({ width, height });
  });

  const blockWidth = Math.max(1, Math.floor(size.height * 2 / 3)), pitch = blockWidth + BLOCK_GAP;
  const filled = Math.round(size.width * Math.max(0, Math.min(100, percent ?? 0)) / 100);
  const blocks = percent === null ? MOVING_BLOCKS : Math.ceil(filled / pitch);
  const block = (index: number) => (
    <div key={index} style={{ position: 'absolute', left: `${index * pitch}px`, top: 0, width: `${blockWidth}px`, height: '100%', background: BAR_COLOR }} />
  );
  const steps = Math.ceil(size.width / pitch) + MOVING_BLOCKS;

  return (
    <div style={{
      width: '100%', height: '100%', boxSizing: 'border-box', padding: '1px',
      border: '1px solid', borderColor: '#808080 #FFF #FFF #808080', background: FACE_COLOR,
    }}>
      <div ref={inside} style={{ position: 'relative', width: '100%', height: '100%', overflow: 'hidden' }}>
        {percent !== null && smooth
          ? <div style={{ width: `${filled}px`, height: '100%', background: BAR_COLOR }} />
          : size.width > 0 && (
            <div style={{
              position: 'absolute', left: 0, top: 0, width: '100%', height: '100%',
              ...(percent === null && {
                left: `${-MOVING_BLOCKS * pitch}px`,
                '--win2k-progress-way': `${steps * pitch}px`,
                animation: `win2k-progress-move ${steps * SECONDS_PER_STEP}s steps(${steps}) infinite`,
              }),
            }}>
              {percent === null && <style>{'@keyframes win2k-progress-move { to { transform: translateX(var(--win2k-progress-way)); } }'}</style>}
              {Array.from({ length: blocks }, (_, index) => block(index))}
            </div>
          )}
      </div>
    </div>
  );
}
