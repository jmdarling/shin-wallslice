export interface Device {
  id: string;
  name: string;
  width: number;
  height: number;
}
export type Anchor =
  'top-left' | 'top-right' | 'center' | 'bottom-left' | 'bottom-right';
export interface Preferences {
  devices: string[];
  method: 'smart' | 'ai' | 'entropy' | 'anchor';
  anchor: Anchor;
  oled: boolean;
  threshold: number;
  organizeIntoDeviceFolders: boolean;
}
export interface Crop {
  left: number;
  top: number;
  width: number;
  height: number;
}
export interface Job {
  id: string;
  width: number;
  height: number;
  smart: Record<string, Crop>;
  oledAnalysis?: OledAnalysis;
  naming?: NamingStatus;
  detection?: DetectionStatus;
}
export interface RenderSettings {
  crops: Record<string, Crop>;
  oled: boolean;
  threshold: number;
}
export interface Manifest {
  revision: string;
  source: string;
  outputs: Record<string, string>;
}
export interface SaveResult {
  state: 'saved' | 'conflicts' | 'failed';
  destination: string;
  saved: string[];
  conflicts: string[];
  confirmation?: string;
  failed: { path: string; message: string }[];
}

export type NamingStatus =
  | { state: 'disabled' | 'pending' }
  | { state: 'succeeded'; name: string }
  | { state: 'failed'; message: string };

export type DetectionStatus =
  | { state: 'disabled' | 'pending' | 'no-subject' }
  | { state: 'succeeded'; crops: Record<string, Crop> }
  | { state: 'failed'; message: string };

export interface OledAnalysis {
  state: 'pending' | 'local' | 'skipped' | 'succeeded' | 'failed';
  candidate: boolean;
  darkPercentage?: number;
  oled: boolean;
  threshold: number;
  evaluated: { cutoff: number; acceptable: boolean }[];
  message?: string;
}

export type FillGroup = 'ready' | 'enlarge' | 'saved' | 'blocked';
export interface FillScan {
  id: string;
  count: number;
}
export interface FillItem {
  downloadId?: string;
  name: string;
  group: FillGroup;
  notes: string[];
  image?: {
    source: string;
    width: number;
    height: number;
    preview: string;
    crop: Crop;
    scale: number;
  };
}
export interface FillResult {
  state: 'saved' | 'skipped' | 'failed';
  message: string;
}
