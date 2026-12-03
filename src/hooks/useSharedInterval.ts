/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useRef } from 'react';
import { sharedTicker } from '../utils/sharedTicker.ts';

export function useSharedInterval(callback: () => void, intervalMs: number) {
  const cbRef = useRef(callback);
  cbRef.current = callback;

  useEffect(() => {
    return sharedTicker.subscribe(intervalMs, () => {
      cbRef.current();
    });
  }, [intervalMs]);
}
