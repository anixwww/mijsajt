import { useEffect, useState } from 'react';

export function WarmReadingLightOverlay({ active }: { active: boolean }) {
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => window.cancelAnimationFrame(raf);
  }, []);

  const visible = active && entered;

  return (
    <>
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-[90] mix-blend-multiply transition-opacity duration-500 ease-out ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          backgroundColor: 'rgba(255, 174, 82, 0.24)',
        }}
      />
      <div
        aria-hidden="true"
        className={`pointer-events-none fixed inset-0 z-[90] transition-opacity duration-500 ease-out ${
          visible ? 'opacity-100' : 'opacity-0'
        }`}
        style={{
          background:
            'radial-gradient(ellipse 88% 72% at 50% 38%, rgba(255, 206, 130, 0.045) 0%, rgba(217, 119, 6, 0.025) 55%, rgba(16, 10, 3, 0.12) 100%)',
        }}
      />
    </>
  );
}
