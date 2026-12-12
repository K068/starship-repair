/// <reference types="vite/client" />
export const solo = import.meta.env.VITE_SOLO === '1';
export interface SoloFields {
  orders?: string;
  transmit?: (ruleId: string) => void;
}
