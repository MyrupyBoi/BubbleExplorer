import type { BubbleApi } from '../shared/types';

declare global {
  interface Window {
    bubbleApi: BubbleApi;
  }
}

export {};
