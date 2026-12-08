export interface ReaderConfig {
  mode: 'hold' | 'toggle';
  lines: number;
  fontSize: number;
  autoHideSeconds: number;
  mouseInput: 'area' | 'icon' | 'none';
  textStyle: 'plain' | 'comment';
}
export interface Layout { columns: number; lines: number; key?: string; }
export interface ContextSnapshot { label: string; lines: string[]; }
export interface WindowToken {
  instanceId: string;
  documentId: number;
  requestId: number;
  windowId: number;
  layoutKey?: string;
}
export interface WindowCandidate extends WindowToken {
  text: string;
  start: number;
  end: number;
  total: number;
  align: 'start' | 'end';
  atStart: boolean;
  atEnd: boolean;
}
export interface RenderAcceptance extends WindowToken { start: number; end: number; }

export interface PageRange { start: number; end: number; }
export interface PaginationToken {
  instanceId: string;
  documentId: number;
  layoutKey: string;
  revealId: number;
  jobId: number;
  chunkId: number;
}
export interface PaginationChunk extends PaginationToken {
  start: number;
  end: number;
  total: number;
  text: string;
}
export interface PaginationResult extends PaginationToken {
  start: number;
  cursor: number;
  pages: PageRange[];
  error?: 'narrow';
}
export interface ReaderProgress {
  instanceId: string;
  documentId: number;
  layoutKey: string;
  current?: number;
  total?: number;
  bookPercent?: number;
}
